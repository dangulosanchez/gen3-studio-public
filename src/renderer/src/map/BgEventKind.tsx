import type { BgEventKindChoice } from '@gen3/contracts'
import React, { useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import type { MapRef } from './map-identity'

/**
 * What a sign, a buried item and a secret base entrance have in common.
 *
 * All three are one record with a different kind in it — a byte in a ROM, a
 * `"type"` in a project's map file — so a sign placed where an item was wanted
 * used to mean deleting it and starting again, throwing away its position for
 * no reason. The kind was fixed at creation and nowhere editable.
 *
 * The control says what the change costs before it is made. Moving between the
 * five sign kinds is free: they differ only in which way the player must face,
 * and the sign keeps its script. Crossing to a buried item or a secret base
 * does not — a script pointer read as an item id is nonsense rather than a
 * smaller number — so what goes is named rather than silently dropped.
 */
export function BgEventKind({
  mapRef,
  sessionId,
  index,
  currentKey,
  onChanged
}: {
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly index: number
  /**
   * What it is now, named rather than numbered.
   *
   * The ROM's byte is meaningless to a project, which writes `"type"` and a
   * facing constant instead — so keying this on the number made every project
   * sign read as "readable from any side" whatever it was.
   */
  readonly currentKey: string
  readonly onChanged: () => void
}): React.JSX.Element | null {
  const api = requireStudioApi()
  const [kinds, setKinds] = useState<readonly BgEventKindChoice[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    void api
      .listBgEventKinds()
      .then((result) => {
        if (live) setKinds(result)
      })
      .catch(() => {
        // Without the list there is nothing to offer, which the render handles.
      })
    return () => {
      live = false
    }
  }, [api])

  if (kinds.length === 0) return null

  const current = kinds.find((kind) => kind.key === currentKey)

  async function change(key: string): Promise<void> {
    const picked = kinds.find((kind) => kind.key === key)
    if (!picked) return
    setBusy(true)
    setError(null)
    try {
      // Both: a ROM reads the byte it stores, a project reads the name. Sending
      // one of them would have been sending the other backend nothing.
      const preview = await api.previewBgEventKind({
        sessionId,
        group: mapRef.group,
        number: mapRef.number,
        index,
        kind: picked.value,
        key: picked.key
      })
      await api.applyChangeSet(sessionId, preview.id)
      onChanged()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="bg-event-kind">
      <label className="event-field">
        <span className="field-label">This is a</span>
        <select
          disabled={busy}
          onChange={(pick) => void change(pick.target.value)}
          value={currentKey}
        >
          {kinds.map((kind) => (
            <option key={kind.key} value={kind.key}>
              {kind.label}
            </option>
          ))}
          {current ? null : (
            <option value={currentKey}>
              {currentKey === '' ? 'Not a kind this game handles' : currentKey}
            </option>
          )}
        </select>
      </label>

      <p className="crud-command-note">
        {current?.family === 'sign'
          ? 'Changing which way it must be read keeps its script. Making it an item or a secret base does not — what a sign holds is not what those hold, and it is cleared.'
          : 'Making this a sign clears what it holds now: a sign runs a script, and an item id is not one.'}
      </p>

      {error ? <span className="map-head-problem">{error}</span> : null}
    </div>
  )
}
