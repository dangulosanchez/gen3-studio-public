import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChangeSetPreview,
  ProjectFlyDestination,
  ProjectFlyDestinationsView,
  ProjectFlyableRequirements,
  ProjectMakeFlyablePreview,
  ProjectRegionLayoutView
} from '@gen3/contracts'
import { ConstantField } from '../map/ConstantField'
import { requireStudioApi } from '../studio-api'
import { useSessionState } from '../shell/session-state'
import { revealElement } from '../shell/reveal'

/**
 * Which place on the region map sends the player where.
 *
 * The companion to the heal-locations panel and a different question from it:
 * that one is *where you arrive*, this is *what sends you there*. Both have to
 * move for a town's fly point to move.
 *
 * `sMapHealLocations` is a plain C array indexed by MAPSEC, and the panel is
 * built around the two ways a section can miss it, because they are not the
 * same problem:
 *
 * - **A hole inside the array.** The compiler zero-fills it, so the section
 *   does not read as null — it reads as group 0, number 0, which in this
 *   project is a real map. Fixable by writing the row.
 * - **An id past the end of the array.** The game indexes off the end
 *   entirely. Every place this hack added is here, and no edit to a line fixes
 *   it: the array has to grow first. The panel says so instead of offering a
 *   box that would write nothing useful.
 *
 * Four sections are decided in compiled code before the table is read, and an
 * edit to one is saved and inert. That is reported on the row and again in the
 * preview, never refused — the row is still the source of truth for anyone who
 * later changes the code.
 */

const VISIBLE_ROWS = 300

type Filter = 'flyable' | 'declared' | 'all' | 'problems'

export function ProjectFlyDestinationsPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [view, setView] = useState<ProjectFlyDestinationsView | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Kept across a tab switch: the search, the filter and (per project) the
  // open destination.
  const [query, setQuery] = useSessionState('project.fly.query', '')
  const [filter, setFilter] = useSessionState<Filter>('project.fly.filter', 'flyable')
  const [selectedId, setSelectedId] = useSessionState<string | null>(
    `project.fly.selected:${sessionId ?? ''}`,
    null
  )

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void requireStudioApi()
      .readProjectFlyDestinations(sessionId)
      .then((result) => {
        if (canceled) return
        setView(result)
        setError(null)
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

  const counts = useMemo(() => {
    const rows = view?.rows ?? []
    return {
      all: rows.length,
      flyable: rows.filter((row) => row.notFlyable === null).length,
      declared: rows.filter((row) => row.declared).length,
      problems: rows.filter((row) => !row.withinArray || (!row.declared && row.withinArray)).length
    }
  }, [view])

  const matches = useMemo(() => {
    const rows = view?.rows ?? []
    const needle = query.toLowerCase().replace(/[_\s]+/g, '')
    return rows.filter((row) => {
      if (filter === 'flyable' && row.notFlyable !== null) return false
      if (filter === 'declared' && !row.declared) return false
      if (filter === 'problems' && row.withinArray && row.declared) return false
      if (needle === '') return true
      const hay = `${row.mapSec}${row.sectionName}${row.mapId ?? ''}${row.healLocation}`
        .toLowerCase()
        .replace(/[_\s]+/g, '')
      return hay.includes(needle)
    })
  }, [filter, query, view])

  const selected = useMemo(
    () => matches.find((row) => row.mapSec === selectedId) ?? matches[0] ?? null,
    [matches, selectedId]
  )

  // The open entry stays in sight: on coming back from another tab, and when
  // a search or a jump from elsewhere lands on one far down the list.
  const listRef = useRef<HTMLOListElement | null>(null)
  useEffect(() => {
    revealElement(listRef.current?.querySelector('.shops__entry--active'))
  }, [selected?.mapSec])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a pokeemerald-expansion project to see where flying takes the player.</p>
      </div>
    )
  }

  if (view !== null && view.status === 'unavailable') {
    return (
      <div className="entity-empty-state">
        <p>{view.reason}</p>
      </div>
    )
  }

  const beyond = (view?.rows ?? []).filter((row) => !row.withinArray)

  return (
    <div className="learn">
      <div className="panel-heading">
        <h2>Fly Destinations</h2>
        <p className="crud-command-note">
          {view === null
            ? 'Reading region_map.c…'
            : `${view.declaredRows.toLocaleString()} rows in an array of ${view.arrayLength.toLocaleString()} slots, over ${view.rows.length.toLocaleString()} declared sections. The A button on the fly map accepts ${view.flyableTypes.join(' and ') || 'nothing'}.`}
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      {beyond.length > 0 && (
        // Worth a card rather than a row chip: this is the only state on the
        // panel that no edit here can resolve, and it is silent in game until
        // the day somebody makes one of these sections flyable.
        <div className="notice-card">
          <strong>
            {beyond.length} {beyond.length === 1 ? 'section is' : 'sections are'} past the end of
            the array.
          </strong>{' '}
          Their MAPSEC ids run beyond <code>sMapHealLocations</code>&rsquo;s{' '}
          {view?.arrayLength ?? 0} slots, so the game would index off the end of it. None is flyable
          today, which is the only reason this is not already a bug. Growing the array is a source
          change this panel does not make:{' '}
          {beyond
            .slice(0, 6)
            .map((row) => row.mapSec)
            .join(', ')}
          {beyond.length > 6 ? ', …' : ''}
        </div>
      )}

      {view !== null && view.notes.length > 0 && (
        <section className="card card--wide">
          {view.notes.map((note) => (
            <p className="crud-command-note" key={note}>
              {note}
            </p>
          ))}
        </section>
      )}

      {view === null ? (
        error === null ? (
          <p className="crud-command-note">Reading…</p>
        ) : null
      ) : (
        <section className="card card--wide">
          <select
            aria-label="Which sections"
            onChange={(changeEvent) => setFilter(changeEvent.target.value as Filter)}
            value={filter}
          >
            <option value="flyable">Flyable ({counts.flyable})</option>
            <option value="declared">With a row ({counts.declared})</option>
            <option value="problems">Missing a row ({counts.problems})</option>
            <option value="all">Every section ({counts.all})</option>
          </select>

          <input
            aria-label="Search fly destinations"
            className="learn__search"
            onChange={(changeEvent) => setQuery(changeEvent.target.value)}
            placeholder="Lavaridge, MAPSEC_ROUTE_101, MAP_OLDALE_TOWN"
            type="search"
            value={query}
          />

          <div className="learn__layout">
            <ol className="learn__species" ref={listRef}>
              {matches.slice(0, VISIBLE_ROWS).map((row) => (
                <li key={row.mapSec}>
                  <button
                    className={
                      row.mapSec === selected?.mapSec
                        ? 'shops__entry shops__entry--active'
                        : 'shops__entry'
                    }
                    onClick={() => setSelectedId(row.mapSec)}
                    type="button"
                  >
                    <span className="shops__entry-name" title={row.mapSec}>
                      {row.sectionName || row.mapSec}
                    </span>
                    <span className="shops__entry-meta">
                      <span className="shops__kind">{status(row)}</span>
                      {row.mapId ?? '—'}
                    </span>
                    <span className="shops__entry-meta">{row.healLocation}</span>
                  </button>
                </li>
              ))}
              {matches.length === 0 && (
                <li className="crud-command-note">Nothing here matches that.</li>
              )}
            </ol>

            <div className="learn__detail">
              {selected === null ? (
                <div className="entity-empty-state">
                  <strong>Pick a section.</strong>
                  <p>
                    Only {counts.flyable} of {counts.all} sections are ones the game will offer; the
                    rest are routes, caves and places whose type the fly map does not accept.
                  </p>
                </div>
              ) : (
                <RowDetail
                  healLocationChoices={view.healLocationChoices}
                  key={`${selected.mapSec}:${version}`}
                  mapChoices={view.mapChoices}
                  row={selected}
                  sessionId={sessionId}
                />
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  )
}

/** The short word for a row's state, for the list chip. */
function status(row: ProjectFlyDestination): string {
  if (!row.withinArray) return 'off the end'
  if (!row.declared) return 'no row'
  if (row.codeOverride !== null) return 'code decides'
  if (row.notFlyable !== null) return 'not flyable'
  return 'flyable'
}

/** One row: the map it names, the heal location it names, and rewriting either. */
function RowDetail({
  row,
  sessionId,
  mapChoices,
  healLocationChoices
}: {
  readonly row: ProjectFlyDestination
  readonly sessionId: string
  readonly mapChoices: readonly string[]
  readonly healLocationChoices: readonly string[]
}): React.JSX.Element {
  const [mapId, setMapId] = useState(row.mapId ?? '')
  const [healLocation, setHealLocation] = useState(row.healLocation)
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // No longer a dead end: a section with no row is exactly what "Make this
  // place flyable" below is for. The map boxes stay disabled because there is
  // no row to edit until that runs.
  const blocked = !row.declared
    ? `${row.mapSec} has no row in sMapHealLocations${
        row.withinArray
          ? ', so the game reads group 0, number 0 for it — a real map, not a null'
          : ', and its id is past the end of the array'
      }. Set it up below rather than editing a line that is not there yet.`
    : null

  const changed = mapId !== (row.mapId ?? '') || healLocation !== row.healLocation

  const stage = useCallback(async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      setPreview(
        await requireStudioApi().previewProjectFlyDestinationEdit({
          sessionId,
          mapSec: row.mapSec,
          // Only what moved is sent, so a heal-location edit never rewrites the
          // two map columns — which matters on the rows where they disagree.
          ...(mapId !== (row.mapId ?? '') ? { mapId: mapId.trim() } : {}),
          ...(healLocation !== row.healLocation ? { healLocation: healLocation.trim() } : {})
        })
      )
    } catch (cause: unknown) {
      setPreview(null)
      setProblem(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }, [healLocation, mapId, row.healLocation, row.mapId, row.mapSec, sessionId])

  const apply = useCallback(async (): Promise<void> => {
    if (preview === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      setPreview(null)
    } catch (cause: unknown) {
      setProblem(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }, [preview, sessionId])

  return (
    <>
      <header className="card-heading-row">
        <h2>{row.sectionName || row.mapSec}</h2>
        <code>{row.mapSec}</code>
      </header>

      <p className="crud-command-note">
        {row.mapsecType ?? 'no explicit type — it falls through to MAPSECTYPE_ROUTE'}
        {row.unlockFlag !== null ? ` · gated on ${row.unlockFlag}` : ''}
        {row.line !== null ? ` · region_map.c:${row.line}` : ''}
      </p>

      {row.notFlyable !== null && (
        <p className="crud-command-note">
          The game will not offer this section: {row.notFlyable}. The row is still real and still
          worth setting — what it holds is what flying here would do.
        </p>
      )}

      {row.codeOverride !== null && (
        <div className="error-card error-card--compact">
          {/* The reader's sentence already names the switch and quotes what it
              returns, so the expression is not repeated here — it is on the
              payload for anyone who wants it. */}
          {row.codeOverride} An edit below is saved and has no effect until that code changes.
        </div>
      )}

      {row.shape === 'split' && (
        <div className="error-card error-card--compact">
          This row&rsquo;s two columns name different maps ({row.groupMap} and {row.numberMap}), so
          one map box cannot describe it. Setting a map here writes both columns to that one map.
        </div>
      )}

      {row.notes.map((note) => (
        <p className="crud-command-note" key={note}>
          {note}
        </p>
      ))}

      {blocked !== null && <div className="error-card error-card--compact">{blocked}</div>}
      {problem !== null && <div className="error-card error-card--compact">{problem}</div>}

      <label className="field-label">
        Fly to which map <em>a map constant; group and number are the build&rsquo;s job</em>
      </label>
      {/* A list rather than a memory test: both boxes take one constant out of
          hundreds, and there was no way to see which ones existed. */}
      <ConstantField
        choices={mapChoices}
        disabled={blocked !== null}
        fieldKey="Fly destination map"
        onChange={setMapId}
        placeholder="MAP_LAVARIDGE_TOWN"
        value={mapId}
      />

      <label className="field-label">
        Arriving at which heal location <em>HEAL_LOCATION_NONE warps to the map instead</em>
      </label>
      <ConstantField
        choices={healLocationChoices}
        disabled={blocked !== null}
        fieldKey="Fly destination heal location"
        onChange={setHealLocation}
        placeholder="HEAL_LOCATION_LAVARIDGE_TOWN"
        value={healLocation}
      />
      <p className="crud-command-note">
        <code>HEAL_LOCATION_NONE</code> is a value and not an absence: it means the player lands on
        the map itself rather than at a Pokémon Center counter.
      </p>

      <div className="shops__actions">
        <button
          className="button"
          disabled={busy || blocked !== null || !changed}
          onClick={() => void stage()}
          type="button"
        >
          Preview this change
        </button>
        <button
          className="button button--quiet"
          disabled={busy || !changed}
          onClick={() => {
            setMapId(row.mapId ?? '')
            setHealLocation(row.healLocation)
          }}
          type="button"
        >
          Reset
        </button>
      </div>

      <MakeFlyable row={row} sessionId={sessionId} />

      {preview !== null && (
        <div className="card card--transaction">
          <header className="card-heading-row">
            <h2>{preview.title}</h2>
            <code>{preview.changedByteCount.toLocaleString()} bytes</code>
          </header>
          <ol className="learn__egg-moves">
            {(preview.files ?? []).map((entry) => (
              <li key={entry.path}>
                <div>
                  <strong>{entry.path}</strong>{' '}
                  <span className="learn__count">
                    {entry.byteDelta > 0 ? `+${entry.byteDelta}` : entry.byteDelta} bytes
                  </span>
                </div>
                <div className="crud-command-note">{entry.summary}</div>
              </li>
            ))}
          </ol>
          <p className="crud-command-note">
            Only the columns that changed are replaced — the row&rsquo;s spacing, its neighbours and
            this hand-maintained file&rsquo;s comments all stay where they are.
          </p>
          {!preview.canApply && preview.blockedReason !== null && (
            <div className="error-card error-card--compact">{preview.blockedReason}</div>
          )}
          <div className="shops__actions">
            <button
              className="button button--primary"
              disabled={busy || !preview.canApply}
              onClick={() => void apply()}
              type="button"
            >
              Apply
            </button>
            <button
              className="button button--quiet"
              disabled={busy}
              onClick={() => setPreview(null)}
              type="button"
            >
              Discard
            </button>
          </div>
        </div>
      )}
    </>
  )
}

/**
 * Everything a place needs before the game will fly the player there.
 *
 * Shown as a checklist rather than a form, because the useful thing to know
 * first is *which* of six things a place already has. Five of the user's towns
 * have none of them, and a form would have implied one missing field.
 *
 * The choice on offer is the flag, and it is a real choice rather than a
 * setting:
 *
 * - **Always flyable** writes no flag, and nothing further is needed. The place
 *   can be flown to from the first minute of a new save. It also gets no icon
 *   on the region map, because an icon's lit state is what a flag is *for*.
 * - **Flyable once visited** is what vanilla towns do, and it writes the flag,
 *   the case and the icon — but a flag has to be set by something, and that
 *   something is a `setflag` in the town's map script. Scripts are not a domain
 *   this backend writes yet, so that one line is stated as the person's job.
 *
 * Neither choice can put the place on the region map. The cursor resolves its
 * position through the map's own layout grid, so a section painted nowhere on
 * it can never be selected however complete these edits are. Said on the
 * checklist, where it cannot be mistaken for done.
 */
function MakeFlyable({
  row,
  sessionId
}: {
  readonly row: ProjectFlyDestination
  readonly sessionId: string
}): React.JSX.Element {
  const [needs, setNeeds] = useState<ProjectFlyableRequirements | null>(null)
  const [mapId, setMapId] = useState(row.mapId ?? '')
  const [healLocation, setHealLocation] = useState('')
  const [useFlag, setUseFlag] = useState(true)
  const [flag, setFlag] = useState(() => suggestFlag(row.mapSec))
  const [preview, setPreview] = useState<ProjectMakeFlyablePreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let canceled = false
    void requireStudioApi()
      .readProjectFlyableRequirements(sessionId, row.mapSec)
      .then((result) => {
        if (!canceled) setNeeds(result)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setProblem(cause instanceof Error ? cause.message : 'Reading the checklist failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [row.mapSec, sessionId])

  const stage = useCallback(async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      setPreview(
        await requireStudioApi().previewProjectMakeFlyable({
          sessionId,
          mapSec: row.mapSec,
          mapId: mapId.trim(),
          ...(healLocation.trim() === '' ? {} : { healLocation: healLocation.trim() }),
          ...(useFlag ? { flag: flag.trim(), declareFlag: true } : { declareFlag: false }),
          allowUndeclaredHealLocation: false
        })
      )
    } catch (cause: unknown) {
      setPreview(null)
      setProblem(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }, [flag, healLocation, mapId, row.mapSec, sessionId, useFlag])

  const apply = useCallback(async (): Promise<void> => {
    if (preview === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      setPreview(null)
    } catch (cause: unknown) {
      setProblem(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }, [preview, sessionId])

  if (needs !== null && needs.flyable && needs.complete) {
    return (
      <>
        <h2>Flying here</h2>
        <p className="crud-command-note">
          This place has everything it needs and the game will fly the player to it.
        </p>
      </>
    )
  }

  return (
    <>
      <h2>Make this place flyable</h2>

      {needs === null ? (
        <p className="crud-command-note">Checking what this place already has…</p>
      ) : (
        <ol className="learn__egg-moves">
          {needs.requirements.map((requirement) => (
            <li key={requirement.id}>
              <div>
                <span className="shops__kind">{requirement.satisfied ? 'have' : 'need'}</span>{' '}
                <strong>{requirement.label}</strong>
              </div>
              <div className="crud-command-note">
                {requirement.detail}
                {!requirement.satisfied && requirement.planner === null && (
                  <> — nothing on this panel can write it.</>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}

      {needs !== null &&
        needs.notes.map((note) => (
          <p className="crud-command-note" key={note}>
            {note}
          </p>
        ))}

      {problem !== null && <div className="error-card error-card--compact">{problem}</div>}

      {needs !== null &&
        !needs.requirements.find((r) => r.id === 'regionMapPosition')?.satisfied && (
          <PlaceOnRegionMap mapSec={row.mapSec} sessionId={sessionId} />
        )}

      <label className="field-label">
        Fly to which map <em>a map constant</em>
      </label>
      <input
        aria-label="Map to fly to"
        onChange={(changeEvent) => setMapId(changeEvent.target.value)}
        placeholder="MAP_EXAMPLE_TOWN"
        type="text"
        value={mapId}
      />

      <label className="field-label">
        Landing at which heal location <em>optional — blank lands on the map itself</em>
      </label>
      <input
        aria-label="Heal location to land at"
        onChange={(changeEvent) => setHealLocation(changeEvent.target.value)}
        placeholder="HEAL_LOCATION_EXAMPLE_TOWN"
        type="text"
        value={healLocation}
      />

      <label className="checkbox-label">
        <input
          checked={useFlag}
          onChange={(changeEvent) => setUseFlag(changeEvent.target.checked)}
          type="checkbox"
        />
        Locked until the player visits, the way vanilla towns are
      </label>

      {useFlag ? (
        <>
          <label className="field-label">
            The flag <em>a free FLAG_UNUSED slot is renamed, so its number never moves</em>
          </label>
          <input
            aria-label="Unlock flag"
            onChange={(changeEvent) => setFlag(changeEvent.target.value)}
            placeholder="FLAG_VISITED_EXAMPLE_TOWN"
            type="text"
            value={flag}
          />
          <p className="crud-command-note">
            Renaming a free slot keeps its number, so existing saves are unaffected — inserting a
            flag would renumber every flag after it. You will still need one{' '}
            <code>setflag {flag || 'FLAG_…'}</code> line in the town&rsquo;s map script; this
            backend does not write scripts yet.
          </p>
        </>
      ) : (
        <p className="crud-command-note">
          Flyable from the first minute of a new save, and nothing further is needed. The town gets
          no icon on the region map — an icon is drawn lit or greyed according to a flag, and this
          way there is no flag to read.
        </p>
      )}

      <div className="shops__actions">
        <button
          className="button"
          disabled={busy || mapId.trim() === '' || (useFlag && flag.trim() === '')}
          onClick={() => void stage()}
          type="button"
        >
          Preview the setup
        </button>
      </div>

      {preview !== null && (
        <div className="card card--transaction">
          <header className="card-heading-row">
            <h2>{preview.title}</h2>
            <code>{preview.changedByteCount.toLocaleString()} bytes</code>
          </header>
          <ol className="learn__egg-moves">
            {(preview.files ?? []).map((entry) => (
              <li key={entry.path}>
                <div>
                  <strong>{entry.path}</strong>{' '}
                  <span className="learn__count">
                    {entry.byteDelta > 0 ? `+${entry.byteDelta}` : entry.byteDelta} bytes
                  </span>
                </div>
                <div className="crud-command-note">{entry.summary}</div>
              </li>
            ))}
          </ol>
          {preview.notes.map((note) => (
            <p className="crud-command-note" key={note}>
              {note}
            </p>
          ))}
          {!preview.canApply && preview.blockedReason !== null && (
            <div className="error-card error-card--compact">{preview.blockedReason}</div>
          )}
          <div className="shops__actions">
            <button
              className="button button--primary"
              disabled={busy || !preview.canApply}
              onClick={() => void apply()}
              type="button"
            >
              Apply
            </button>
            <button
              className="button button--quiet"
              disabled={busy}
              onClick={() => setPreview(null)}
              type="button"
            >
              Discard
            </button>
          </div>
        </div>
      )}
    </>
  )
}

/** `MAPSEC_EXAMPLE_TOWN` → `FLAG_VISITED_EXAMPLE_TOWN`, the vanilla shape. */
function suggestFlag(mapSec: string): string {
  return `FLAG_VISITED_${mapSec.replace(/^MAPSEC_/, '')}`
}

/**
 * Putting a place on the region map, which is what the cursor actually reads.
 *
 * Two files, written together. `region_map_layout.h` is a 28×15 grid of MAPSEC
 * ids and `GetMapSecIdAt` resolves the cursor through it — a section painted
 * nowhere is one the cursor finds nothing at, so the name window stays empty
 * and the A button does nothing. `region_map_sections.json` holds the
 * rectangle, which does *not* drive the name (that comes from the id the grid
 * gave) but does decide where the fly icon is drawn.
 *
 * Painting without the rectangle puts the icon in the map's top-left corner,
 * because an undeclared rectangle takes the template's 0,0 1×1 default.
 * Setting the rectangle without painting draws an icon over cells that select
 * nothing. Hence one change, never two buttons.
 *
 * The grid is drawn rather than described, because "x 9, y 0, 2 by 2" is not an
 * answer to "where on the map", and because the mistake this feature will
 * actually make is painting over a neighbour — which is obvious on a picture
 * and invisible in four numbers.
 */
function PlaceOnRegionMap({
  mapSec,
  sessionId
}: {
  readonly mapSec: string
  readonly sessionId: string
}): React.JSX.Element {
  const [view, setView] = useState<ProjectRegionLayoutView | null>(null)
  const [x, setX] = useState(0)
  const [y, setY] = useState(0)
  const [width, setWidth] = useState(2)
  const [height, setHeight] = useState(2)
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let canceled = false
    void requireStudioApi()
      .readProjectRegionLayout(sessionId)
      .then((result) => {
        if (!canceled) setView(result)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setProblem(cause instanceof Error ? cause.message : 'Reading the region map grid failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [sessionId])

  const stage = async (): Promise<void> => {
    setBusy(true)
    setProblem(null)
    try {
      setPreview(
        await requireStudioApi().previewProjectPlaceOnRegionMap({
          sessionId,
          mapSec,
          x,
          y,
          width,
          height
        })
      )
    } catch (cause: unknown) {
      setPreview(null)
      setProblem(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }

  const apply = async (): Promise<void> => {
    if (preview === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      setPreview(null)
    } catch (cause: unknown) {
      setProblem(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }

  if (view === null || view.status !== 'ready') {
    return (
      <p className="crud-command-note">
        {view === null ? 'Reading the region map grid…' : view.reason}
      </p>
    )
  }

  const inRectangle = (cellX: number, cellY: number): boolean =>
    cellX >= x && cellX < x + width && cellY >= y && cellY < y + height

  return (
    <div className="region-grid">
      <p className="crud-command-note">
        This place holds no cell on the region map grid, so the cursor finds nothing where it should
        be. Pick where it goes — the grid below is the map, and a cell already holding another
        section is one this would take from it.
      </p>

      <div
        className="region-grid__cells"
        style={{ gridTemplateColumns: `repeat(${view.width}, 1fr)` }}
      >
        {view.cells.map((cell, at) => {
          const cellX = at % view.width
          const cellY = Math.floor(at / view.width)
          const taken = cell !== 'MAPSEC_NONE'
          return (
            <button
              className={
                inRectangle(cellX, cellY)
                  ? 'region-grid__cell region-grid__cell--picked'
                  : taken
                    ? 'region-grid__cell region-grid__cell--taken'
                    : 'region-grid__cell'
              }
              key={at}
              onClick={() => {
                setX(cellX)
                setY(cellY)
              }}
              title={`${cellX},${cellY} — ${cell.replace(/^MAPSEC_/, '')}`}
              type="button"
            />
          )
        })}
      </div>

      <label className="field-label">
        Size <em>most towns are 1×1; cities are 2×2</em>
      </label>
      <div className="project-sprite__import">
        <input
          aria-label="Width in cells"
          max={view.width}
          min={1}
          onChange={(changeEvent) => setWidth(Math.max(1, Number(changeEvent.target.value)))}
          type="number"
          value={width}
        />
        <input
          aria-label="Height in cells"
          max={view.height}
          min={1}
          onChange={(changeEvent) => setHeight(Math.max(1, Number(changeEvent.target.value)))}
          type="number"
          value={height}
        />
      </div>

      <p className="crud-command-note">
        At {x},{y}, {width}×{height}.{' '}
        {view.remainingSectionIds < 20
          ? `This project has room for ${view.remainingSectionIds} more sections before a grid cell overflows its type.`
          : ''}
      </p>

      {problem !== null && <div className="error-card error-card--compact">{problem}</div>}

      <div className="shops__actions">
        <button className="button" disabled={busy} onClick={() => void stage()} type="button">
          Preview the placement
        </button>
      </div>

      {preview !== null && (
        <div className="card card--transaction">
          <header className="card-heading-row">
            <h2>{preview.title}</h2>
          </header>
          <ol className="learn__egg-moves">
            {(preview.files ?? []).map((entry) => (
              <li key={entry.path}>
                <div>
                  <strong>{entry.path}</strong>
                </div>
                <div className="crud-command-note">{entry.summary}</div>
              </li>
            ))}
          </ol>
          {!preview.canApply && preview.blockedReason !== null && (
            <div className="error-card error-card--compact">{preview.blockedReason}</div>
          )}
          <div className="shops__actions">
            <button
              className="button button--primary"
              disabled={busy || !preview.canApply}
              onClick={() => void apply()}
              type="button"
            >
              Apply
            </button>
            <button
              className="button button--quiet"
              disabled={busy}
              onClick={() => setPreview(null)}
              type="button"
            >
              Discard
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
