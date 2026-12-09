import type {
  AllocationFloorView,
  MapCreatePreview,
  MapGroupList,
  MapSummary
} from '@gen3/contracts'
import React, { useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import { mapKey } from './map-identity'
import { MapChoice } from './MapChoice'

/**
 * Adding a map to the game.
 *
 * Three decisions, in the order somebody actually makes them: which group it
 * joins, what it looks like, and how the player gets there. Everything else a
 * map header holds is copied from the map the layout came from, because a new
 * map is nearly always another one of something.
 *
 * ## What the panel is really for
 *
 * The write is safe and verified; the parts worth showing are the ones a mapper
 * cannot see:
 *
 * - **Its number is decided, not chosen.** A map's number is its index in its
 *   group, so a new map lands on the end. Inserting anywhere else would
 *   renumber every warp in the game that names a later map, which is why the
 *   number is shown rather than offered.
 * - **Sharing a layout is not copying one.** Sharing means editing the new map
 *   edits the old one. Both are legitimate; only one is a surprise.
 * - **A map nothing leads to cannot be visited.** Offered rather than forced,
 *   because a hacker may be about to write the warp themselves — but the
 *   default is to hook it up, since an unreachable map is the more common
 *   mistake.
 */
export function NewMapDialog({
  sessionId,
  maps,
  onClose,
  onCreated
}: {
  readonly sessionId: string
  readonly maps: readonly MapSummary[]
  readonly onClose: () => void
  readonly onCreated: (key: { group: number; number: number }) => void
}): React.JSX.Element {
  const api = requireStudioApi()
  const [groups, setGroups] = useState<MapGroupList | null>(null)
  const [floor, setFloor] = useState<AllocationFloorView | null>(null)
  const [group, setGroup] = useState<number | null>(null)
  const [name, setName] = useState('')
  const [donor, setDonor] = useState<string>('')
  /** Empty by default: "add a map" nearly always means a new one, not a clone. */
  const [mode, setMode] = useState<'blank' | 'copy' | 'share'>('blank')
  const [width, setWidth] = useState('20')
  const [height, setHeight] = useState('20')
  const [hookUp, setHookUp] = useState(true)
  const [warpFrom, setWarpFrom] = useState<string>('')
  const [warpIndex, setWarpIndex] = useState(0)
  const [preview, setPreview] = useState<MapCreatePreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    void Promise.all([api.listMapGroups(sessionId), api.readAllocationFloor(sessionId)])
      .then(([list, view]) => {
        if (!live) return
        setGroups(list)
        setFloor(view)
        setGroup((current) => current ?? list.groups[0]?.index ?? null)
      })
      .catch((cause: unknown) => {
        if (live) setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      live = false
    }
  }, [api, sessionId])

  const chosenGroup = groups?.groups.find((candidate) => candidate.index === group) ?? null
  const donorMap = maps.find((map) => mapKey(map) === donor) ?? null
  const warpMap = maps.find((map) => mapKey(map) === warpFrom) ?? null
  const needsName = groups?.needsName === true

  async function describe(): Promise<void> {
    if (group === null || !donorMap) return
    setBusy(true)
    setError(null)
    try {
      setPreview(
        await api.previewMapCreate({
          sessionId,
          group,
          name: needsName ? name.trim() : undefined,
          layout:
            mode === 'blank'
              ? {
                  kind: 'blank',
                  group: donorMap.group,
                  number: donorMap.number,
                  width: Math.max(1, Number(width) || 1),
                  height: Math.max(1, Number(height) || 1)
                }
              : { kind: mode, group: donorMap.group, number: donorMap.number },
          reachableFrom:
            hookUp && warpMap ? { group: warpMap.group, number: warpMap.number, warpIndex } : null
        })
      )
    } catch (cause) {
      setPreview(null)
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  async function apply(): Promise<void> {
    if (!preview) return
    setBusy(true)
    try {
      await api.applyChangeSet(sessionId, preview.id)
      onCreated({ group: preview.group, number: preview.number })
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const shell = (body: React.JSX.Element): React.JSX.Element => (
    <div
      className="script-overlay"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
      role="presentation"
    >
      <section aria-modal="true" className="map-resize" role="dialog">
        <header className="map-help-head">
          <div>
            <span className="eyebrow">World</span>
            <h2>Add a map</h2>
          </div>
          <div className="script-viewer-actions">
            <button className="script-viewer-button" onClick={onClose} type="button">
              Close
            </button>
          </div>
        </header>
        <div className="map-help-body">{body}</div>
      </section>
    </div>
  )

  if (groups && !groups.canAddMaps) {
    return shell(<p className="map-note map-note--error">{groups.reason}</p>)
  }

  return shell(
    <div className="new-map-form">
      <label className="event-field">
        <span className="field-label">Which group it joins</span>
        <select
          onChange={(change) => {
            setGroup(Number(change.target.value))
            setPreview(null)
          }}
          value={group ?? ''}
        >
          {(groups?.groups ?? []).map((candidate) => (
            <option key={candidate.index} value={candidate.index}>
              {candidate.index} · {candidate.label} ({candidate.mapCount} maps)
            </option>
          ))}
        </select>
      </label>

      {chosenGroup ? (
        <p className="crud-command-note">
          It will be map{' '}
          <strong>
            {chosenGroup.index}.{chosenGroup.mapCount}
          </strong>
          . A map’s number is its index in its group, so a new one goes on the end — inserting would
          renumber every warp in the game that names a later map.
        </p>
      ) : null}

      {needsName ? (
        <label className="event-field">
          <span className="field-label">What it is called</span>
          <input
            onChange={(change) => {
              setName(change.target.value)
              setPreview(null)
            }}
            placeholder="SunsetHarbour"
            spellCheck={false}
            type="text"
            value={name}
          />
          <span className="crud-command-note">
            Its folder and the stem of its constants: SunsetHarbour becomes MAP_SUNSET_HARBOUR.
          </span>
        </label>
      ) : null}

      <MapChoice
        detail={(map) => `${map.width}×${map.height}`}
        groups={groups?.groups ?? []}
        label="What it looks like"
        maps={maps}
        onPick={(map) => {
          setDonor(mapKey(map))
          setPreview(null)
        }}
        placeholder="Search a map to base it on"
        value={donorMap}
      />

      <span className="field-label">And what it is</span>
      <div className="event-recipe-options">
        {(
          [
            ['blank', 'Empty, this size'],
            ['copy', 'A copy of it'],
            ['share', 'Share its layout']
          ] as const
        ).map(([id, label]) => (
          <button
            className={mode === id ? 'event-recipe event-recipe--chosen' : 'event-recipe'}
            key={id}
            onClick={() => {
              setMode(id)
              setPreview(null)
            }}
            type="button"
          >
            {label}
          </button>
        ))}
      </div>

      {mode === 'blank' ? (
        <div className="field-grid">
          <label className="event-field">
            <span className="field-label">Width</span>
            <input
              min={1}
              onChange={(change) => {
                setWidth(change.target.value)
                setPreview(null)
              }}
              type="number"
              value={width}
            />
          </label>
          <label className="event-field">
            <span className="field-label">Height</span>
            <input
              min={1}
              onChange={(change) => {
                setHeight(change.target.value)
                setPreview(null)
              }}
              type="number"
              value={height}
            />
          </label>
        </div>
      ) : null}

      <p className="crud-command-note">
        {mode === 'blank'
          ? 'A new grid of that size, in the chosen map’s tilesets and filled with whatever it is mostly made of — grass for a route, floor for a house. Paint from there.'
          : mode === 'copy'
            ? 'Its own copy of that map’s grid, which you can edit without touching the original.'
            : 'The very same layout. Editing this map then edits the other one too.'}
      </p>

      <label className="crud-command-note">
        <input
          checked={hookUp}
          onChange={(change) => {
            setHookUp(change.target.checked)
            setPreview(null)
          }}
          type="checkbox"
        />{' '}
        Send an existing warp here, so the map can be walked to.
      </label>

      {hookUp ? (
        <div className="field-grid">
          <MapChoice
            groups={groups?.groups ?? []}
            label="From map"
            maps={maps}
            onPick={(map) => {
              setWarpFrom(mapKey(map))
              setPreview(null)
            }}
            value={warpMap}
          />
          <label className="event-field">
            <span className="field-label">Its warp number</span>
            <input
              min={0}
              onChange={(change) => {
                setWarpIndex(Number(change.target.value))
                setPreview(null)
              }}
              type="number"
              value={warpIndex}
            />
          </label>
        </div>
      ) : null}

      {floor?.floor !== null && floor !== null ? (
        <p className="crud-command-note">
          Allocating above 0x{floor.floor.toString(16).toUpperCase()} —{' '}
          {floor.freeAboveFloor.toLocaleString()} free bytes there.
        </p>
      ) : null}

      {error ? <span className="map-head-problem">{error}</span> : null}

      {preview ? (
        <div className="event-recipe-preview">
          <p>
            Adds map{' '}
            <strong>
              {preview.group}.{preview.number}
            </strong>
            , {preview.width}×{preview.height}, with{' '}
            {preview.layoutIsPrivate ? 'its own layout' : 'a shared layout'} (
            {preview.layoutName || `id ${preview.layoutId}`}).
            {preview.reachableFrom
              ? ` Reached from ${preview.reachableFrom}, arriving at ` +
                (preview.arrivesAt
                  ? `(${preview.arrivesAt.x}, ${preview.arrivesAt.y}).`
                  : 'its doorway.')
              : ' Nothing leads to it yet.'}
          </p>
          {preview.files && preview.files.length > 0 ? (
            <ul className="new-map-files">
              {preview.files.map((file) => (
                <li key={file.path}>
                  <code>{file.path}</code> — {file.summary}
                </li>
              ))}
            </ul>
          ) : null}
          {preview.arrivalIsBlocked ? (
            <p className="event-recipe-caution">
              The player would arrive on a tile they cannot stand on. The map is sound — move the
              warp, or paint that square walkable, before walking in.
            </p>
          ) : null}
          <div className="event-editor-actions">
            <span className="overview-datum">{preview.changedByteCount} bytes ready</span>
            <button
              className="button button--quiet"
              disabled={busy}
              onClick={() => setPreview(null)}
              type="button"
            >
              Back
            </button>
            <button
              className="button button--primary"
              disabled={busy}
              onClick={() => void apply()}
              type="button"
            >
              Add the map
            </button>
          </div>
        </div>
      ) : (
        <div className="event-editor-actions">
          <button className="button button--quiet" onClick={onClose} type="button">
            Cancel
          </button>
          <button
            className="button button--primary"
            disabled={
              busy ||
              group === null ||
              !donorMap ||
              (hookUp && !warpFrom) ||
              (needsName && name.trim() === '')
            }
            onClick={() => void describe()}
            type="button"
          >
            Preview
          </button>
        </div>
      )}
    </div>
  )
}
