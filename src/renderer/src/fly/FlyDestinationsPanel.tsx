import type {
  ChangeSetPreview,
  FlyDestinationEditPreview,
  FlyDestinationSummary
} from '@gen3/contracts'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { ArrivalMap } from './ArrivalMap'
import { RegionFlyMap } from './RegionFlyMap'

/**
 * Where flying takes the player.
 *
 * The companion to the heal-location panel, and a different question from it. A
 * heal location is *where you arrive*; this is *which place on the region map
 * sends you there*. Both are needed to move a town's fly point, and until now
 * only one of them existed.
 *
 * Laid out as a map beside one row rather than fifty rows in a column, because
 * the question is a geographic one. The map marks every section the game will
 * actually offer, which is also the panel's central caveat made visible: a
 * section the compiled `GetMapsecType` has no fly answer for is not marked, and
 * no edit to this table will change that.
 *
 * Two further facts are shown on the row itself:
 *
 * - Four sections are decided in code before this table is read — Littleroot
 *   picks by the player's gender, Ever Grande by whether the League is known,
 *   and Southern Island and the Battle Frontier are compiled constants.
 * - The destination is drawn, not just named, because "map 0.9" is not an
 *   answer to "where does this go".
 */
export function FlyDestinationsPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [rows, setRows] = useState<readonly FlyDestinationSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [selected, setSelected] = useState<number | null>(null)
  const [draftState, setDraftState] = useState<{
    readonly mapSecId: number
    readonly version: number
    readonly group: number
    readonly number: number
    readonly heal: number
  } | null>(null)
  const [staged, setStaged] = useState<{
    readonly mapSecId: number
    readonly label: string
    readonly preview: FlyDestinationEditPreview | ChangeSetPreview
    readonly version: number
  } | null>(null)
  const [busy, setBusy] = useState(false)

  const preview =
    staged !== null && staged.version === version && staged.mapSecId === selected ? staged : null

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void requireStudioApi()
      .readFlyDestinations(sessionId)
      .then((result) => {
        if (canceled) return
        setRows(result)
        setError(null)
        // Land on something rather than an empty pane; the first flyable
        // section is the one a person opening this panel is looking at.
        setSelected(
          (current) =>
            current ?? result.find((entry) => entry.notFlyable === null)?.mapSecId ?? null
        )
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the fly table failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [sessionId, version])

  const row = useMemo(
    () => rows?.find((entry) => entry.mapSecId === selected) ?? null,
    [rows, selected]
  )

  // The draft belongs to the row and the document it was made against.
  const draft =
    draftState !== null && draftState.mapSecId === selected && draftState.version === version
      ? draftState
      : null

  const group = draft?.group ?? row?.group ?? 0
  const number = draft?.number ?? row?.number ?? 0
  const heal = draft?.heal ?? row?.healLocationId ?? 0

  const flyable = useMemo(
    () => new Set((rows ?? []).filter((entry) => entry.notFlyable === null).map((e) => e.mapSecId)),
    [rows]
  )

  const stage = useCallback(async (): Promise<void> => {
    if (!sessionId || row === null) return
    setBusy(true)
    setError(null)
    try {
      const result = await requireStudioApi().previewFlyDestinationEdit({
        sessionId,
        mapSecId: row.mapSecId,
        group,
        number,
        healLocationId: heal
      })
      setStaged({ mapSecId: row.mapSecId, label: 'Fly destination', preview: result, version })
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }, [group, heal, number, row, sessionId, version])

  /**
   * Moving where the player lands, from the picture.
   *
   * A different table from this panel's own — `sHealLocations` — reached
   * through the operation the respawn panel already uses. The heal id is
   * one-based, so its row is one less.
   */
  const moveArrival = useCallback(
    async (tileX: number, tileY: number): Promise<void> => {
      if (!sessionId || row === null || row.healLocationId === 0) return
      if (row.healGroup === null || row.healNumber === null) return
      setBusy(true)
      setError(null)
      try {
        const result = await requireStudioApi().previewHealLocationEdit({
          sessionId,
          index: row.healLocationId - 1,
          group: row.healGroup,
          number: row.healNumber,
          x: tileX,
          y: tileY
        })
        setStaged({
          mapSecId: row.mapSecId,
          label: `Arrival tile ${tileX}, ${tileY}`,
          preview: result,
          version
        })
      } catch (cause: unknown) {
        setError(cause instanceof Error ? cause.message : 'Preparing the change failed.')
      } finally {
        setBusy(false)
      }
    },
    [row, sessionId, version]
  )

  const apply = useCallback(async (): Promise<void> => {
    if (!sessionId || preview === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.preview.id)
      setStaged(null)
      setDraftState(null)
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }, [preview, sessionId])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a ROM to see where flying goes.</p>
      </div>
    )
  }

  const edit = (next: Partial<{ group: number; number: number; heal: number }>): void => {
    if (row === null) return
    setDraftState({ mapSecId: row.mapSecId, version, group, number, heal, ...next })
  }
  const changed =
    row !== null && (group !== row.group || number !== row.number || heal !== row.healLocationId)

  const visible = (rows ?? []).filter((entry) => showAll || entry.notFlyable === null)

  return (
    <div className="fly-destinations">
      <div className="panel-heading">
        <h2>Fly Destinations</h2>
        <p className="crud-command-note">
          Where the region map sends the player. Sets the map and the heal location on it; the
          respawn panel sets where that heal location actually is.
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      <div className="fly-destinations__layout">
        <div className="fly-destinations__aside">
          <RegionFlyMap
            flyable={flyable}
            onSelect={setSelected}
            selected={selected}
            sessionId={sessionId}
          />

          <label className="fly-destinations__toggle">
            <input
              checked={showAll}
              onChange={(changeEvent) => setShowAll(changeEvent.target.checked)}
              type="checkbox"
            />
            List the sections the game will not offer
          </label>

          <ol className="fly-destinations__list">
            {visible.map((entry) => (
              <li key={entry.mapSecId}>
                <button
                  className={
                    entry.mapSecId === selected
                      ? 'fly-destinations__row fly-destinations__row--active'
                      : 'fly-destinations__row'
                  }
                  onClick={() => setSelected(entry.mapSecId)}
                  type="button"
                >
                  <span className="fly-destinations__row-name">{entry.sectionName}</span>
                  <span className="fly-destinations__row-meta">
                    {entry.notFlyable !== null && (
                      <span className="fly-destinations__badge">Not offered</span>
                    )}
                    {entry.codeOverride !== null && (
                      <span className="fly-destinations__badge fly-destinations__badge--code">
                        Code decides
                      </span>
                    )}
                    {/* For a town the section and its map share a name, and
                        printing it twice reads as a mistake. */}
                    {entry.mapName && entry.mapName !== entry.sectionName
                      ? entry.mapName
                      : `${entry.group}.${entry.number}`}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </div>

        <section className="fly-destinations__detail">
          {row === null ? (
            <p className="crud-command-note">Choose a place.</p>
          ) : (
            <>
              <header className="card-heading-row">
                <h2>{row.sectionName}</h2>
                <code>MAPSEC {row.mapSecId}</code>
              </header>

              {row.codeOverride !== null && (
                <p className="fly-row__note fly-row__note--override">{row.codeOverride}</p>
              )}
              {row.notFlyable !== null && <p className="fly-row__note">{row.notFlyable}</p>}

              <div className="fly-destinations__destination">
                <div className="fly-row__fields">
                  <label>
                    Map group
                    <input
                      max={255}
                      min={0}
                      onChange={(e) => edit({ group: Number(e.target.value) })}
                      type="number"
                      value={group}
                    />
                  </label>
                  <label>
                    Map number
                    <input
                      max={255}
                      min={0}
                      onChange={(e) => edit({ number: Number(e.target.value) })}
                      type="number"
                      value={number}
                    />
                  </label>
                  <label>
                    Heal location
                    <input
                      max={255}
                      min={0}
                      onChange={(e) => edit({ heal: Number(e.target.value) })}
                      type="number"
                      value={heal}
                    />
                  </label>
                </div>
              </div>

              <ArrivalMap
                group={row.healGroup ?? group}
                number={row.healNumber ?? number}
                onPick={row.healLocationId === 0 ? null : moveArrival}
                sessionId={sessionId}
                tilesTall={row.healMapHeight}
                tilesWide={row.healMapWidth}
                version={version}
                x={row.healX}
                y={row.healY}
              />

              <p className="fly-row__destination">
                <span className="fly-row__label">
                  {row.healLocationId === 0 ? 'Warps to' : 'Heal location'}
                </span>{' '}
                {row.healLocationId === 0
                  ? row.mapName || `map ${group}.${number}`
                  : `${row.healLocationId} · ${row.healMapName || `map ${row.healGroup}.${row.healNumber}`}`}
              </p>

              <div className="shops__actions">
                <button disabled={!changed || busy} onClick={() => void stage()} type="button">
                  Prepare change
                </button>
                {draft !== null && (
                  <button onClick={() => setDraftState(null)} type="button">
                    Discard
                  </button>
                )}
              </div>

              {preview !== null && (
                <div className="card card--transaction">
                  <p>
                    {preview.label} — {preview.preview.changedByteCount} bytes.
                  </p>
                  {'unknownMap' in preview.preview && preview.preview.unknownMap && (
                    <p className="crud-command-note">
                      This ROM has no map {group}.{number}. Written anyway, because a hack may add
                      it.
                    </p>
                  )}
                  {'overriddenByCode' in preview.preview && preview.preview.overriddenByCode && (
                    <p className="crud-command-note">
                      The fly code decides this section for itself, so this change will not affect
                      flying.
                    </p>
                  )}
                  <button disabled={busy} onClick={() => void apply()} type="button">
                    Apply
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </div>
    </div>
  )
}
