import type { HealLocationSummary } from '@gen3/contracts'
import React, { useCallback, useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import type { MapRef } from './map-identity'

/**
 * Where the player wakes up.
 *
 * Shown on the map that hosts a heal location rather than as a table of
 * twenty-two rows somewhere else, because the question people have is "does
 * this town send you here, and where exactly" — and the answer is a tile on the
 * map already on screen.
 *
 * **Adding one is not offered, and the panel says why.** The table's length is
 * a compile-time constant in the shipped code: `GetHealLocation` bounds-checks
 * with `ARRAY_COUNT(sHealLocations)` and `GetHealLocationIndexByMap` loops to
 * the same value, both compiled to immediates. Growing it means patching
 * instructions. Saying so is more useful than a button that fails.
 */
export function HealLocationPanel({
  mapRef,
  sessionId,
  onSaved,
  scope = 'this-map'
}: {
  readonly mapRef: MapRef
  readonly sessionId: string
  readonly onSaved: () => void
  /**
   * `this-map` answers "does this town send the player here"; `all` shows the
   * whole table, which is the only view that lets somebody take over an entry
   * their hack does not use — the practical move, since none can be added.
   */
  readonly scope?: 'this-map' | 'all'
}): React.JSX.Element | null {
  const [all, setAll] = useState<readonly HealLocationSummary[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [draft, setDraft] = useState<Record<number, { x: number; y: number }>>({})

  const reload = useCallback(() => {
    void requireStudioApi()
      .readHealLocations(sessionId)
      .then(setAll)
      .catch(() => setAll([]))
  }, [sessionId])

  useEffect(reload, [reload])

  if (!all) return null

  const onThisMap = (location: HealLocationSummary): boolean =>
    location.group === mapRef.group && location.number === mapRef.number
  const here = all.filter(onThisMap)
  const shown = scope === 'all' ? all : here

  const move = async (
    location: HealLocationSummary,
    x: number,
    y: number,
    toThisMap = false
  ): Promise<void> => {
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      const preview = await requireStudioApi().previewHealLocationEdit({
        sessionId,
        index: location.index,
        group: toThisMap ? mapRef.group : location.group,
        number: toThisMap ? mapRef.number : location.number,
        x,
        y
      })
      if (!preview.canApply) {
        setError(preview.blockedReason ?? 'That cannot be applied.')
        return
      }
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      // Reported rather than refused: a map mid-resize is a legitimate state to
      // be in, and this is a fact about the result, not about the write.
      if (preview.outsideMap)
        setNote('That tile is outside this map, so the player would arrive off the grid.')
      reload()
      onSaved()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Moving the heal location failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className={scope === 'all' ? 'heal-locations heal-locations--all' : 'heal-locations'}>
      {scope === 'this-map' ? <span className="eyebrow">Respawn</span> : null}

      {scope === 'all' ? (
        <p className="crud-command-note">
          Every place the player can wake up. Which {all.length} they are is fixed — the game checks
          this list against a length compiled into its code — so a new town becomes a respawn point
          by taking over an entry your hack does not use.
        </p>
      ) : null}

      {shown.length === 0 ? (
        <p className="crud-command-note">
          Nothing sends the player here. {all.length} places in this ROM do, and which they are is
          fixed — the game checks the list against a length compiled into its code, so one can be
          moved but another cannot be added.
        </p>
      ) : (
        shown.map((location) => {
          const edited = draft[location.index]
          const x = edited?.x ?? location.x
          const y = edited?.y ?? location.y
          const changed = x !== location.x || y !== location.y
          const mine = onThisMap(location)

          return (
            <div
              className={mine ? 'heal-location heal-location--here' : 'heal-location'}
              key={location.index}
            >
              <span className="overview-datum heal-location-where">
                {location.index}
                {/* The name is the region section, which several maps share —
                    Brendan's bedroom and May's are both "LITTLEROOT TOWN" — so the
                    map's own number goes beside it. Without that, two entries
                    pointing at different maps read identically. */}
                {scope === 'all'
                  ? ` · ${location.mapName || 'Unnamed'} · ${location.group}.${location.number}`
                  : ''}
              </span>
              <label className="event-field">
                <span className="field-label">X</span>
                <input
                  max={0xffff}
                  min={0}
                  onChange={(input) =>
                    setDraft((current) => ({
                      ...current,
                      [location.index]: { x: Number(input.target.value), y }
                    }))
                  }
                  type="number"
                  value={x}
                />
              </label>
              <label className="event-field">
                <span className="field-label">Y</span>
                <input
                  max={0xffff}
                  min={0}
                  onChange={(input) =>
                    setDraft((current) => ({
                      ...current,
                      [location.index]: { x, y: Number(input.target.value) }
                    }))
                  }
                  type="number"
                  value={y}
                />
              </label>
              <button
                className="button button--quiet"
                disabled={!changed || busy}
                onClick={() => void move(location, x, y)}
                type="button"
              >
                Move
              </button>
              {/* The whole point of showing the table: repointing an entry your
                  hack does not use is how a new town becomes a respawn point. */}
              {scope === 'all' && !mine ? (
                <button
                  className="button button--quiet"
                  disabled={busy}
                  onClick={() => void move(location, x, y, true)}
                  title={`Send the player to this map instead of ${location.mapName || 'wherever it points now'}`}
                  type="button"
                >
                  Take it over
                </button>
              ) : null}
            </div>
          )
        })
      )}

      {error ? <span className="map-head-problem">{error}</span> : null}
      {note ? <p className="map-note">{note}</p> : null}
    </div>
  )
}
