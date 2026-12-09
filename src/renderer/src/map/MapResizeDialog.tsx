import type { ChangeSetPreview, HealLocationSummary, MapRender, MapSummary } from '@gen3/contracts'
import { anchorShift, resizeBlockers, type ResizeAnchor } from '@gen3/rom-maps'
import React, { useEffect, useState } from 'react'
import { requireStudioApi } from '../studio-api'

/**
 * Changing how big a map is.
 *
 * The first operation in the map editor that changes a structure's *size*, so
 * it is the first one that has to find somewhere to put the result. All of that
 * lives behind `previewMapLayoutResize`; this asks the questions and shows what
 * the answers would cost.
 *
 * Three things it says out loud, because each is a way to lose work quietly:
 *
 * - **Which edges move.** The anchor picks the corner or edge that stays put;
 *   the picture shows the old map where it will sit, the new ground hatched and
 *   what a crop removes in red. Everything standing on the map moves with it.
 * - **Who else is affected.** Most maps in the game share their layout, and
 *   resizing one resizes all of them — and moving a shared layout's content is
 *   refused, because every other map's events would need moving too.
 * - **What would fall off.** An event, heal point or connection a crop would
 *   push off the map is listed here, from the same arithmetic the operation
 *   uses (`resizeBlockers`), and the operation refuses it rather than leaving
 *   something where the player cannot stand.
 */

/** Metatiles per side, matching the bound the request schema enforces. */
const MAX_SIDE = 4096

/** The anchor grid, in reading order. */
const ANCHORS: readonly ResizeAnchor[] = [
  'top-left',
  'top',
  'top-right',
  'left',
  'center',
  'right',
  'bottom-left',
  'bottom',
  'bottom-right'
]

const EVENT_WORDS: Readonly<Record<string, string>> = {
  object: 'person',
  warp: 'warp',
  coord: 'trigger',
  background: 'sign'
}

/** "3 columns on the left", "1 row off the bottom" — what each edge does. */
function edgeChanges(
  map: { readonly width: number; readonly height: number },
  width: number,
  height: number,
  shift: { readonly dx: number; readonly dy: number }
): string[] {
  const say = (count: number, unit: string, side: string): string | null => {
    if (count === 0) return null
    const amount = `${Math.abs(count)} ${unit}${Math.abs(count) === 1 ? '' : 's'}`
    return count > 0 ? `adds ${amount} on the ${side}` : `crops ${amount} off the ${side}`
  }
  return [
    say(shift.dy, 'row', 'top'),
    say(height - map.height - shift.dy, 'row', 'bottom'),
    say(shift.dx, 'column', 'left'),
    say(width - map.width - shift.dx, 'column', 'right')
  ].filter((part): part is string => part !== null)
}

export function MapResizeDialog({
  map: summary,
  render,
  sessionId,
  onClose,
  onApplied
}: {
  readonly map: MapSummary
  readonly render: MapRender | null
  readonly sessionId: string
  readonly onClose: () => void
  readonly onApplied: () => void
}): React.JSX.Element {
  // The size is the render's when there is one. The list's summary is not
  // re-read after an undo, so it can still hold the size the undo took back —
  // and every anchor below is arithmetic on this number, so a stale one puts
  // the map in the wrong place in the picture and refuses crops that are fine.
  const map =
    render?.status === 'ready'
      ? { ...summary, width: render.width, height: render.height }
      : summary
  const [width, setWidth] = useState(map.width)
  const [height, setHeight] = useState(map.height)
  const [anchor, setAnchor] = useState<ResizeAnchor>('top-left')
  const [picture, setPicture] = useState<string | null>(null)
  const [heals, setHeals] = useState<readonly HealLocationSummary[]>([])
  const [acceptShared, setAcceptShared] = useState(false)
  const [detaching, setDetaching] = useState(false)
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', dismiss)
    return () => window.removeEventListener('keydown', dismiss)
  }, [onClose])

  // The map drawn small, for the picture of where it will sit. Either backend
  // draws one; a map that cannot be drawn gets an outline instead.
  useEffect(() => {
    let canceled = false
    void requireStudioApi()
      .readMapThumbnail(sessionId, map.group, map.number, 256)
      .then((thumbnail) => {
        if (!canceled && thumbnail.status === 'ready') setPicture(thumbnail.imageUrl)
      })
      .catch(() => undefined)
    // A list that does not read leaves the operation's own check to name them.
    void requireStudioApi()
      .readHealLocations(sessionId)
      .then((all) => {
        if (!canceled) setHeals(all)
      })
      .catch(() => undefined)
    return () => {
      canceled = true
    }
  }, [sessionId, map.group, map.number])

  const shared = map.layoutSharedBy > 1
  const unchanged = width === map.width && height === map.height
  const valid = width > 0 && height > 0 && width <= MAX_SIDE && height <= MAX_SIDE
  const shift = anchorShift(anchor, map, { width, height })
  const moves = shift.dx !== 0 || shift.dy !== 0
  const events = render?.status === 'ready' ? render.events : []

  /**
   * What the crop would push off the map, by the operation's own rule.
   *
   * The events and neighbours are already here and the heal points are one
   * read away, so the list is shown before anything is asked for. The
   * operation checks again and is the one that refuses; a project's whiteout
   * respawn tile is in its check and not in this one.
   */
  const blockers = resizeBlockers(
    map,
    { width, height },
    shift,
    [
      ...events.map((event) => ({
        name: `${EVENT_WORDS[event.kind] ?? event.kind} ${event.index}`,
        x: event.x,
        y: event.y
      })),
      ...heals
        .filter((heal) => heal.group === map.group && heal.number === map.number)
        .map((heal) => ({ name: `heal location ${heal.index + 1}`, x: heal.x, y: heal.y }))
    ],
    (render?.status === 'ready' ? render.neighbours : []).map((neighbour) => ({
      name: neighbour.name,
      edge: neighbour.direction,
      offset: neighbour.offset,
      neighbourLength:
        neighbour.direction === 'West' || neighbour.direction === 'East'
          ? neighbour.height
          : neighbour.width
    }))
  )
  const changes = edgeChanges(map, width, height, shift)

  /** The operation may not be wired into this build yet. */
  const api = requireStudioApi() as Partial<ReturnType<typeof requireStudioApi>>
  const available = typeof api.previewMapLayoutResize === 'function'

  const propose = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      setPreview(
        await requireStudioApi().previewMapLayoutResize({
          sessionId,
          group: map.group,
          number: map.number,
          width,
          height,
          acceptShared,
          anchor
        })
      )
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Preparing the resize failed.')
    } finally {
      setBusy(false)
    }
  }

  /**
   * Give this map a private layout, so the resize touches only it.
   *
   * Two operations rather than one, deliberately: detaching is a change worth
   * seeing in the history on its own, and worth being able to undo on its own.
   * The dialog stays open and the shared warning goes away once the map reloads
   * with a layout of its own.
   */
  const detachFirst = async (): Promise<void> => {
    setDetaching(true)
    setError(null)
    try {
      const detached = await requireStudioApi().previewMapLayoutDetach({
        sessionId,
        group: map.group,
        number: map.number
      })
      if (!detached.canApply) {
        setError(detached.blockedReason ?? 'That cannot be applied.')
        return
      }
      await requireStudioApi().applyChangeSet(sessionId, detached.id)
      setPreview(null)
      setAcceptShared(false)
      onApplied()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Detaching the layout failed.')
    } finally {
      setDetaching(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (!preview) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      onApplied()
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Applying the resize failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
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
            <span className="eyebrow">Layout</span>
            <h2>Resize this map</h2>
          </div>
          <div className="script-viewer-actions">
            <span className="overview-datum">Esc</span>
            <button className="script-viewer-button" onClick={onClose} type="button">
              Close
            </button>
          </div>
        </header>

        <div className="map-help-body">
          {!available ? (
            <p className="map-note">
              Resizing is unavailable in this build — the operation is not exposed on the bridge.
            </p>
          ) : null}

          <div className="map-resize-size">
            <label className="event-field">
              <span className="field-label">Width</span>
              <input
                max={MAX_SIDE}
                min={1}
                onChange={(event) => {
                  setPreview(null)
                  setWidth(Number(event.target.value))
                }}
                type="number"
                value={width}
              />
            </label>
            <span className="map-resize-times">×</span>
            <label className="event-field">
              <span className="field-label">Height</span>
              <input
                max={MAX_SIDE}
                min={1}
                onChange={(event) => {
                  setPreview(null)
                  setHeight(Number(event.target.value))
                }}
                type="number"
                value={height}
              />
            </label>
            <span className="overview-datum">
              was {map.width} × {map.height}
            </span>
          </div>

          <div className="map-resize-placement">
            <div aria-label="Which part stays put" className="map-resize-anchors" role="group">
              {ANCHORS.map((choice) => (
                <button
                  aria-label={`Keep the ${choice.replace('-', ' ')} fixed`}
                  aria-pressed={anchor === choice}
                  className="map-resize-anchor"
                  key={choice}
                  onClick={() => {
                    setPreview(null)
                    setError(null)
                    setAnchor(choice)
                  }}
                  title={`Keep the ${choice.replace('-', ' ')} fixed`}
                  type="button"
                />
              ))}
            </div>
            <ResizePicture
              events={events}
              height={height}
              map={map}
              picture={picture}
              shift={shift}
              width={width}
            />
          </div>

          <p className="crud-command-note">
            {changes.length === 0 ? 'The size is unchanged.' : `This ${changes.join(', ')}.`}{' '}
            {moves
              ? 'Everything standing on the map — people, warps, triggers, signs, a heal point — ' +
                'moves with it, and each neighbour’s connection back moves to match. Scripts that ' +
                'place things by coordinate (setobjectxy, setmetatile, a warp to x, y) are not ' +
                'changed; check them after.'
              : 'Nothing already on the map moves.'}
            {width < map.width || height < map.height
              ? ' Cropping discards what was in the part being removed.'
              : ''}
          </p>

          {blockers.length > 0 ? (
            <p className="map-head-problem">
              {blockers.length === 1 ? 'This would be' : `${blockers.length} things would be`} off
              the map — {blockers.slice(0, 4).join(' · ')}
              {blockers.length > 4 ? ' …' : ''}. Move {blockers.length === 1 ? 'it' : 'them'} first,
              or keep a different edge fixed.
            </p>
          ) : null}

          {shared && moves ? (
            <p className="map-head-problem">
              Only the top-left corner can stay put on a layout {map.layoutSharedBy} maps share:
              moving its content would move it under every one of them. Give this map its own layout
              first.
            </p>
          ) : null}

          {shared ? (
            <div className="resize-shared">
              <p className="crud-command-note">
                This layout is used by {map.layoutSharedBy} maps. Resizing it resizes all of them —
                unless this map is given a copy of its own first.
              </p>
              {/* Until detach existed, acknowledging was the only answer this
                  dialog could offer. It is still the right one when the maps are
                  meant to stay identical, so it stays — beside the other. */}
              <button
                className="button button--primary"
                disabled={busy || detaching}
                onClick={() => void detachFirst()}
                type="button"
              >
                {detaching ? 'Giving it its own layout…' : 'Give this map its own layout first'}
              </button>
              <label className="map-toggle">
                <input
                  checked={acceptShared}
                  onChange={(event) => {
                    setPreview(null)
                    setAcceptShared(event.target.checked)
                  }}
                  type="checkbox"
                />
                …or resize all {map.layoutSharedBy} together
              </label>
            </div>
          ) : null}

          {error ? <div className="error-card error-card--compact">{error}</div> : null}

          {preview ? (
            <p className="crud-command-note">
              {preview.files
                ? `${preview.title}. Rewrites ${preview.files.map((file) => file.path).join(', ')}.`
                : `${preview.changedByteCount} bytes across ${preview.patches.length} ${
                    preview.patches.length === 1 ? 'patch' : 'patches'
                  }.`}
              {preview.canApply
                ? preview.files
                  ? ''
                  : ' The resized grid was written to a copy of the ROM and read back to check it came out right.'
                : ` Cannot apply: ${preview.blockedReason ?? 'no reason given'}`}
            </p>
          ) : null}

          <div className="event-editor-actions">
            {preview?.canApply ? (
              <button
                className="button button--primary"
                disabled={busy}
                onClick={() => void apply()}
                type="button"
              >
                Apply
              </button>
            ) : (
              <button
                className="button button--primary"
                disabled={
                  busy ||
                  !available ||
                  unchanged ||
                  !valid ||
                  (shared && !acceptShared) ||
                  (shared && moves) ||
                  blockers.length > 0
                }
                onClick={() => void propose()}
                type="button"
              >
                {unchanged ? 'Nothing to change' : 'Prepare'}
              </button>
            )}
            <button
              className="button button--quiet"
              disabled={busy}
              onClick={onClose}
              type="button"
            >
              Cancel
            </button>
          </div>
        </div>
      </section>
    </div>
  )
}

/**
 * The old map drawn where it will sit inside the new bounds.
 *
 * In metatile units, so the arithmetic is the operation's and the browser does
 * the scaling. New ground is hatched; what a crop removes is red; each event
 * is a dot where it will stand, red if the crop would push it off. The new
 * bounds are the outline — what is outside it is gone after Apply.
 */
function ResizePicture({
  map,
  width,
  height,
  shift,
  picture,
  events
}: {
  readonly map: MapSummary
  readonly width: number
  readonly height: number
  readonly shift: { readonly dx: number; readonly dy: number }
  readonly picture: string | null
  readonly events: MapRender['events']
}): React.JSX.Element {
  const { dx, dy } = shift
  const left = Math.min(0, dx)
  const top = Math.min(0, dy)
  const right = Math.max(width, dx + map.width)
  const bottom = Math.max(height, dy + map.height)
  const pad = Math.max(1, Math.round(Math.max(right - left, bottom - top) / 40))
  // Half a tile on a small map; on a big one that is a pixel or two, so a dot
  // keeps about the same size on screen whatever the map.
  const dot = Math.max(0.45, Math.max(right - left, bottom - top) / 100)

  // The old map's rectangle with the part that survives cut out of it — what
  // is left is what the crop removes. Even-odd fill makes the inner one a hole.
  const keep = {
    x0: Math.max(0, dx),
    y0: Math.max(0, dy),
    x1: Math.min(width, dx + map.width),
    y1: Math.min(height, dy + map.height)
  }
  const rect = (x0: number, y0: number, x1: number, y1: number): string =>
    `M${x0} ${y0}H${x1}V${y1}H${x0}Z`
  const cropped =
    rect(dx, dy, dx + map.width, dy + map.height) +
    (keep.x1 > keep.x0 && keep.y1 > keep.y0 ? rect(keep.x0, keep.y0, keep.x1, keep.y1) : '')

  return (
    <svg
      aria-label={`The ${map.width} × ${map.height} map inside the new ${width} × ${height}`}
      className="map-resize-picture"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      viewBox={`${left - pad} ${top - pad} ${right - left + pad * 2} ${bottom - top + pad * 2}`}
    >
      <defs>
        <pattern
          height="2"
          id="map-resize-hatch"
          patternTransform="rotate(45)"
          patternUnits="userSpaceOnUse"
          width="2"
        >
          <rect className="map-resize-hatch-ground" height="2" width="2" />
          <line className="map-resize-hatch-line" x1="0" x2="0" y1="0" y2="2" />
        </pattern>
      </defs>
      <rect fill="url(#map-resize-hatch)" height={height} width={width} x={0} y={0} />
      {picture ? (
        <image
          height={map.height}
          href={picture}
          preserveAspectRatio="none"
          width={map.width}
          x={dx}
          y={dy}
        />
      ) : (
        <rect className="map-resize-old" height={map.height} width={map.width} x={dx} y={dy} />
      )}
      <path className="map-resize-cropped" d={cropped} fillRule="evenodd" />
      <rect className="map-resize-bounds" height={height} width={width} x={0} y={0} />
      {events.map((event) => {
        const x = event.x + dx
        const y = event.y + dy
        const wasOn = event.x >= 0 && event.y >= 0 && event.x < map.width && event.y < map.height
        const off = wasOn && (x < 0 || y < 0 || x >= width || y >= height)
        return (
          <circle
            className={off ? 'map-resize-event map-resize-event--off' : 'map-resize-event'}
            cx={x + 0.5}
            cy={y + 0.5}
            key={`${event.kind}-${event.index}`}
            r={dot}
          />
        )
      })}
    </svg>
  )
}
