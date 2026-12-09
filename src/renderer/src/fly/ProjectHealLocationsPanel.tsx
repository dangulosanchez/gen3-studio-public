import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChangeSetPreview,
  ProjectHealLocation,
  ProjectHealLocationEditRequest,
  ProjectHealLocationsView
} from '@gen3/contracts'
import { requireStudioApi } from '../studio-api'
import { useSessionState } from '../shell/session-state'
import { revealElement } from '../shell/reveal'
import { FilterSelect } from '../overworld/FilterSelect'
import type { FilterSelectOption } from '../overworld/filter-select-model'
import { mapLabel } from '../map/map-identity'

/**
 * Where the player wakes up, as a pokeemerald-expansion project declares it.
 *
 * `src/data/heal_locations.json` is the source; `src/data/heal_locations.h` and
 * `include/constants/heal_locations.h` are generated from it by `mapjson`. So
 * every edit here is a source edit, staged and previewed like any other, and
 * the two generated files are absent from the preview because the next build
 * writes them from what the change leaves behind.
 *
 * Three facts about this file shape the panel, and each is stated on screen
 * rather than only honoured in the code:
 *
 * **A declared respawn coordinate and an effective one are different things.**
 * A record with no `respawn_x` does not respawn at zero — the template supplies
 * `DEFAULT_POKEMON_CENTER_X`. Typing that same number in is therefore a real
 * edit and not a no-op: it takes the field off the template for good. The panel
 * keeps them apart with a checkbox rather than a prefilled box, because a
 * prefilled box would offer no way to say "leave this following the template"
 * and would silently pin every field it showed.
 *
 * **File order is the enum.** A record's constant is its index plus one, so
 * adding appends and removing renumbers everything after it. Scripts name the
 * constant and survive that; a save file stores the number and does not, which
 * is why removing says how many records it moves before it does it.
 *
 * **A map may hold two heal locations**, so the list is of records and not of
 * maps — the ROM-side panel is per-map and this one deliberately is not.
 *
 * The map and NPC fields are `FilterSelect`s over the project's own maps and
 * their object events, the same instrument the Maps inspector's Region card
 * uses, so a shouted constant is never the only way a place or a person is
 * named — its display name leads and the constant follows as the small line.
 */

const VISIBLE_ROWS = 200

/** One project map, as this panel needs it: its constant, its source name — the
 * key `readProjectMapScripts` takes — and a display name to lead with. */
interface MapChoice {
  readonly id: string
  readonly name: string
  readonly group: number
  readonly number: number
  readonly displayName: string
}

async function loadMapChoices(sessionId: string): Promise<readonly MapChoice[]> {
  const [mapList, scriptsIndex] = await Promise.all([
    requireStudioApi().listMaps(sessionId),
    requireStudioApi().readProjectScriptsIndex(sessionId)
  ])
  const metaByPosition = new Map(
    scriptsIndex.maps.map((entry) => [`${entry.group}.${entry.number}`, entry])
  )
  const choices: MapChoice[] = []
  for (const map of mapList.maps) {
    const meta = metaByPosition.get(`${map.group}.${map.number}`)
    if (!meta) continue
    choices.push({
      id: meta.id,
      name: meta.name,
      group: map.group,
      number: map.number,
      displayName: mapLabel(map)
    })
  }
  choices.sort((left, right) => left.displayName.localeCompare(right.displayName))
  return choices
}

function buildMapOptions(choices: readonly MapChoice[]): readonly FilterSelectOption<string>[] {
  return choices.map((choice) => ({
    value: choice.id,
    label: `${choice.displayName} · ${choice.id}`,
    keywords: `${choice.name} ${choice.group}.${choice.number}`
  }))
}

/** So a value this project's own map/NPC scan did not surface — typed by hand,
 * or from a project this scan could not fully read — still shows as itself
 * rather than blanking the picker to "Select…". */
function ensureOption(
  options: readonly FilterSelectOption<string>[],
  current: string,
  labelFor: (value: string) => string
): readonly FilterSelectOption<string>[] {
  if (options.some((option) => option.value === current)) return options
  return [{ value: current, label: labelFor(current) }, ...options]
}

/** `LOCALID_PLAYERS_HOUSE_1F_MOM` to `Players House 1F Mom`. */
function npcLabel(localId: string): string {
  const withoutPrefix = localId.startsWith('LOCALID_')
    ? localId.slice('LOCALID_'.length)
    : localId
  const words = withoutPrefix
    .split('_')
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
  return words.length > 0 ? words.join(' ') : localId
}

/**
 * A map's object events that declare a `local_id`, as `LOCALID_*` options.
 *
 * Read through `readProjectMapScripts`, which already walks every object,
 * coord and background event on a map for the Script Debugger and keeps
 * `local_id` beside each one that names a script — precisely the people a
 * respawn point can name. Cached per session and map, because switching
 * between two heal locations that respawn to the same nurse is the common
 * case, not the rare one.
 */
const npcOptionsCache = new Map<string, Promise<readonly FilterSelectOption<string>[]>>()

function loadNpcOptions(
  sessionId: string,
  mapChoices: readonly MapChoice[],
  mapConstant: string
): Promise<readonly FilterSelectOption<string>[]> {
  const cacheKey = `${sessionId}:${mapConstant}`
  const cached = npcOptionsCache.get(cacheKey)
  if (cached) return cached

  const promise = (async (): Promise<readonly FilterSelectOption<string>[]> => {
    const choice = mapChoices.find((entry) => entry.id === mapConstant)
    if (!choice) return []
    try {
      const view = await requireStudioApi().readProjectMapScripts(sessionId, choice.name)
      const seen = new Set<string>()
      const options: FilterSelectOption<string>[] = []
      for (const reference of view.references) {
        if (reference.kind !== 'object' || reference.localId === null) continue
        if (seen.has(reference.localId)) continue
        seen.add(reference.localId)
        options.push({
          value: reference.localId,
          label: `${npcLabel(reference.localId)} · ${reference.localId}`
        })
      }
      options.sort((left, right) => left.label.localeCompare(right.label))
      return options
    } catch {
      return []
    }
  })()

  npcOptionsCache.set(cacheKey, promise)
  return promise
}

export function ProjectHealLocationsPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [view, setView] = useState<ProjectHealLocationsView | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Kept across a tab switch: the search and (per project) the open location.
  const [query, setQuery] = useSessionState('project.heal.query', '')
  const [selectedId, setSelectedId] = useSessionState<string | null>(
    `project.heal.selected:${sessionId ?? ''}`,
    null
  )
  const [mapChoices, setMapChoices] = useState<readonly MapChoice[]>([])

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void requireStudioApi()
      .readProjectHealLocations(sessionId)
      .then((result) => {
        if (canceled) return
        setView(result)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the heal locations failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [sessionId, version])

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false
    void loadMapChoices(sessionId).then((result) => {
      if (!canceled) setMapChoices(result)
    })
    return () => {
      canceled = true
    }
  }, [sessionId, version])

  const mapNameByConstant = useMemo(() => {
    const map = new Map<string, string>()
    for (const choice of mapChoices) map.set(choice.id, choice.displayName)
    return map
  }, [mapChoices])

  const matches = useMemo(() => {
    const locations = view?.locations ?? []
    const needle = normalize(query)
    if (needle === '') return locations
    return locations.filter((location) => {
      const hay = normalize(
        `${location.id} ${location.map} ${location.respawnMap ?? ''} ${location.respawnNpc ?? ''} ` +
          `${mapNameByConstant.get(location.map) ?? ''}`
      )
      return hay.includes(needle) || hay.replace(/ /g, '').includes(needle.replace(/ /g, ''))
    })
  }, [query, view, mapNameByConstant])

  const selected = useMemo(
    () => matches.find((location) => location.id === selectedId) ?? matches[0] ?? null,
    [matches, selectedId]
  )

  // The open entry stays in sight: on coming back from another tab, and when
  // a search or a jump from elsewhere lands on one far down the list.
  const listRef = useRef<HTMLOListElement | null>(null)
  useEffect(() => {
    revealElement(listRef.current?.querySelector('.shops__entry--active'))
  }, [selected?.id])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a pokeemerald-expansion project to see where its heal locations send the player.</p>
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

  return (
    <div className="learn">
      <div className="crud-breadcrumb">World / Heal Locations</div>
      <header className="crud-header">
        <div>
          <h1>Heal Locations</h1>
          <p>
            {view === null
              ? 'Reading heal_locations.json…'
              : `${view.locations.length.toLocaleString()} places a blackout sends the player back to, each with where it respawns.`}
          </p>
        </div>
      </header>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      {view === null ? (
        error === null ? (
          <p className="crud-command-note">Reading…</p>
        ) : null
      ) : view.locations.length === 0 ? (
        <div className="entity-empty-state">
          <strong>No heal locations are declared.</strong>
          <p>
            {view.sourcePath} holds no records. Nothing here is broken — a project can be valid that
            way, and adding the first one below is how it gets one.
          </p>
        </div>
      ) : (
        <section className="card card--wide">
          <input
            aria-label="Search heal locations"
            className="learn__search"
            onChange={(changeEvent) => setQuery(changeEvent.target.value)}
            placeholder="Oldale, MAP_PETALBURG_CITY, HEAL_LOCATION_LAVARIDGE_TOWN"
            type="search"
            value={query}
          />
          <p className="crud-command-note">
            The place, its constant, the respawn map and the NPC are all searched.{' '}
            {matches.length > VISIBLE_ROWS
              ? `Showing ${VISIBLE_ROWS} of ${matches.length.toLocaleString()} matches — narrow the search to see the rest.`
              : `${matches.length.toLocaleString()} ${matches.length === 1 ? 'match' : 'matches'}.`}
          </p>

          <div className="learn__layout">
            <ol className="learn__species" ref={listRef}>
              {matches.slice(0, VISIBLE_ROWS).map((location) => (
                <li key={location.id}>
                  <button
                    className={
                      location.id === selected?.id
                        ? 'shops__entry shops__entry--active'
                        : 'shops__entry'
                    }
                    onClick={() => setSelectedId(location.id)}
                    type="button"
                  >
                    <span className="shops__entry-name" title={location.map}>
                      {mapNameByConstant.get(location.map) ?? location.map}
                    </span>
                    <span className="shops__entry-meta">
                      {/* The constant's value, not the array index, because that
                          is the number scripts and save files carry. */}
                      <span className="shops__kind">#{location.index + 1}</span>
                      {location.x}, {location.y}
                    </span>
                    <span className="shops__entry-meta">{location.map}</span>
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
                  <strong>Pick a heal location.</strong>
                  <p>
                    A map can hold two — a Pokémon Center and a rival&rsquo;s house both send the
                    player somewhere — so these are records rather than maps.
                  </p>
                </div>
              ) : (
                <LocationDetail
                  count={view.locations.length}
                  key={`${selected.id}:${version}`}
                  location={selected}
                  mapChoices={mapChoices}
                  sessionId={sessionId}
                />
              )}
            </div>
          </div>

          {/* Keyed by the document, so an applied change remounts this with a
              cleared draft rather than leaving a preview on screen that names a
              record which may no longer be the last one. */}
          <AddLocation count={view.locations.length} key={version} mapChoices={mapChoices} sessionId={sessionId} />
        </section>
      )}
    </div>
  )
}

/**
 * One record: where it puts the player, what it respawns to, and taking it out.
 *
 * The move and the respawn are two edits the file's own tools stage
 * separately, but they read as one intent — "this record should now say
 * this" — so they share one change count, one Reset and one Review Changes →
 * Apply footer, the same shape Engine Config uses for its own per-toggle
 * edits. Removing stays its own action below: it is destructive and singular
 * rather than something that accumulates.
 */
function LocationDetail({
  count,
  location,
  mapChoices,
  sessionId
}: {
  readonly count: number
  readonly location: ProjectHealLocation
  readonly mapChoices: readonly MapChoice[]
  readonly sessionId: string
}): React.JSX.Element {
  const [map, setMap] = useState(location.map)
  const [x, setX] = useState(String(location.x))
  const [y, setY] = useState(String(location.y))

  const [respawnMap, setRespawnMap] = useState(location.respawnMap ?? '')
  const [respawnNpc, setRespawnNpc] = useState(location.respawnNpc ?? '')
  const [pinX, setPinX] = useState(location.respawnX !== null)
  const [pinY, setPinY] = useState(location.respawnY !== null)
  const [respawnX, setRespawnX] = useState(String(location.respawnX ?? location.effectiveRespawnX))
  const [respawnY, setRespawnY] = useState(String(location.respawnY ?? location.effectiveRespawnY))

  const [previews, setPreviews] = useState<readonly ChangeSetPreview[] | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const [removePreview, setRemovePreview] = useState<ChangeSetPreview | null>(null)
  const [removeProblem, setRemoveProblem] = useState<string | null>(null)
  const [removeBusy, setRemoveBusy] = useState(false)

  const [npcOptions, setNpcOptions] = useState<readonly FilterSelectOption<string>[]>([])

  useEffect(() => {
    if (respawnMap === '') {
      setNpcOptions([])
      return () => undefined
    }
    let canceled = false
    void loadNpcOptions(sessionId, mapChoices, respawnMap).then((options) => {
      if (!canceled) setNpcOptions(options)
    })
    return () => {
      canceled = true
    }
  }, [sessionId, mapChoices, respawnMap])

  const arrivalMapOptions = useMemo(
    () => ensureOption(buildMapOptions(mapChoices), map, (value) => value),
    [mapChoices, map]
  )
  const respawnMapOptions = useMemo(() => {
    const base: FilterSelectOption<string>[] = [
      { value: '', label: 'None — the record has no respawn map' },
      ...buildMapOptions(mapChoices)
    ]
    return ensureOption(base, respawnMap, (value) => value)
  }, [mapChoices, respawnMap])
  const respawnNpcOptions = useMemo(() => {
    const base: FilterSelectOption<string>[] = [
      { value: '', label: 'None — the record has no respawn NPC' },
      ...npcOptions
    ]
    return ensureOption(base, respawnNpc, (value) => `${npcLabel(value)} · ${value}`)
  }, [npcOptions, respawnNpc])

  const dirtyMove = map !== location.map || x !== String(location.x) || y !== String(location.y)
  const baselineRespawnX = String(location.respawnX ?? location.effectiveRespawnX)
  const baselineRespawnY = String(location.respawnY ?? location.effectiveRespawnY)
  const dirtyRespawn =
    respawnMap !== (location.respawnMap ?? '') ||
    respawnNpc !== (location.respawnNpc ?? '') ||
    pinX !== (location.respawnX !== null) ||
    pinY !== (location.respawnY !== null) ||
    (pinX && respawnX !== baselineRespawnX) ||
    (pinY && respawnY !== baselineRespawnY)
  const changeCount = (dirtyMove ? 1 : 0) + (dirtyRespawn ? 1 : 0)

  const buildMoveEdit = useCallback((): ProjectHealLocationEditRequest['edit'] | null => {
    const nextX = Number.parseInt(x, 10)
    const nextY = Number.parseInt(y, 10)
    if (!Number.isInteger(nextX) || !Number.isInteger(nextY)) {
      setProblem('Both coordinates have to be whole numbers.')
      return null
    }
    return { kind: 'move', id: location.id, map: map.trim(), x: nextX, y: nextY }
  }, [location.id, map, x, y])

  const buildRespawnEdit = useCallback((): ProjectHealLocationEditRequest['edit'] | null => {
    const declared = (pin: boolean, text: string): number | null => {
      if (!pin) return null
      const value = Number.parseInt(text, 10)
      return Number.isInteger(value) ? value : null
    }
    if (pinX && !Number.isInteger(Number.parseInt(respawnX, 10))) {
      setProblem('A pinned respawn X has to be a whole number.')
      return null
    }
    if (pinY && !Number.isInteger(Number.parseInt(respawnY, 10))) {
      setProblem('A pinned respawn Y has to be a whole number.')
      return null
    }
    return {
      kind: 'respawn',
      id: location.id,
      respawnMap: respawnMap.trim() === '' ? null : respawnMap.trim(),
      respawnNpc: respawnNpc.trim() === '' ? null : respawnNpc.trim(),
      respawnX: declared(pinX, respawnX),
      respawnY: declared(pinY, respawnY)
    }
  }, [location.id, pinX, pinY, respawnMap, respawnNpc, respawnX, respawnY])

  const pendingEdits = useCallback((): ProjectHealLocationEditRequest['edit'][] | null => {
    const edits: ProjectHealLocationEditRequest['edit'][] = []
    if (dirtyMove) {
      const edit = buildMoveEdit()
      if (edit === null) return null
      edits.push(edit)
    }
    if (dirtyRespawn) {
      const edit = buildRespawnEdit()
      if (edit === null) return null
      edits.push(edit)
    }
    return edits
  }, [dirtyMove, dirtyRespawn, buildMoveEdit, buildRespawnEdit])

  const resetAll = useCallback((): void => {
    setMap(location.map)
    setX(String(location.x))
    setY(String(location.y))
    setRespawnMap(location.respawnMap ?? '')
    setRespawnNpc(location.respawnNpc ?? '')
    setPinX(location.respawnX !== null)
    setPinY(location.respawnY !== null)
    setRespawnX(String(location.respawnX ?? location.effectiveRespawnX))
    setRespawnY(String(location.respawnY ?? location.effectiveRespawnY))
    setPreviews(null)
    setProblem(null)
  }, [location])

  const reviewChanges = useCallback(async (): Promise<void> => {
    setProblem(null)
    const edits = pendingEdits()
    if (edits === null || edits.length === 0) return
    setBusy(true)
    try {
      const results: ChangeSetPreview[] = []
      for (const edit of edits) {
        results.push(await requireStudioApi().previewProjectHealLocationEdit({ sessionId, edit }))
      }
      setPreviews(results)
    } catch (cause: unknown) {
      setPreviews(null)
      setProblem(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setBusy(false)
    }
  }, [pendingEdits, sessionId])

  const apply = useCallback(async (): Promise<void> => {
    if (previews === null) return
    setBusy(true)
    setProblem(null)
    try {
      // Re-previewed immediately ahead of each apply, the way Engine Config's
      // batch does: the move and the respawn edit touch the same record, so
      // applying the first changes what the second's `before` has to match.
      const edits = pendingEdits() ?? []
      for (const edit of edits) {
        const fresh = await requireStudioApi().previewProjectHealLocationEdit({ sessionId, edit })
        if (!fresh.canApply) {
          throw new Error(fresh.blockedReason ?? 'That change could not be applied.')
        }
        await requireStudioApi().applyChangeSet(sessionId, fresh.id)
      }
      setPreviews(null)
    } catch (cause: unknown) {
      setProblem(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }, [previews, pendingEdits, sessionId])

  const stageRemove = useCallback(async (): Promise<void> => {
    setRemoveBusy(true)
    setRemoveProblem(null)
    try {
      setRemovePreview(
        await requireStudioApi().previewProjectHealLocationEdit({
          sessionId,
          edit: { kind: 'remove', id: location.id }
        })
      )
    } catch (cause: unknown) {
      setRemovePreview(null)
      setRemoveProblem(cause instanceof Error ? cause.message : 'Preparing the change failed.')
    } finally {
      setRemoveBusy(false)
    }
  }, [location.id, sessionId])

  const applyRemove = useCallback(async (): Promise<void> => {
    if (removePreview === null) return
    setRemoveBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, removePreview.id)
      setRemovePreview(null)
    } catch (cause: unknown) {
      setRemoveProblem(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setRemoveBusy(false)
    }
  }, [removePreview, sessionId])

  const previewFileCount =
    previews === null ? 0 : previews.reduce((sum, entry) => sum + (entry.files?.length ?? 0), 0)
  const previewBlocked = previews !== null && previews.some((entry) => !entry.canApply)

  return (
    <>
      <header className="card-heading-row">
        <h2>Edit</h2>
        <code>{location.id}</code>
      </header>

      {problem !== null && <div className="error-card error-card--compact">{problem}</div>}

      <h2>Where the player arrives</h2>
      <label className="field-label">Which map</label>
      <FilterSelect
        ariaLabel="Which map this heal location is on"
        onChange={setMap}
        options={arrivalMapOptions}
        placeholder="Oldale Town, MAP_OLDALE_TOWN…"
        value={map}
      />
      <label className="field-label">Tile</label>
      <input
        aria-label="Arrival X"
        onChange={(changeEvent) => setX(changeEvent.target.value)}
        type="number"
        value={x}
      />
      <input
        aria-label="Arrival Y"
        onChange={(changeEvent) => setY(changeEvent.target.value)}
        type="number"
        value={y}
      />

      <h2>Where a blackout respawns</h2>
      <p className="crud-command-note">
        A field left as &ldquo;None&rdquo; or unpinned is <em>absent from the file</em>, which is not
        the same as writing its default. An absent respawn coordinate follows the template — this
        record&rsquo;s would land at {location.effectiveRespawnX}, {location.effectiveRespawnY} — and
        pinning that same number takes it off the template for good.
      </p>
      <label className="field-label">Respawn map</label>
      <FilterSelect
        ariaLabel="Respawn map"
        onChange={setRespawnMap}
        options={respawnMapOptions}
        placeholder="Oldale Town Pokémon Center 1F…"
        value={respawnMap}
      />
      <label className="field-label">Respawn NPC</label>
      <FilterSelect
        ariaLabel="Respawn NPC"
        disabled={respawnMap === ''}
        emptyLabel={
          respawnMap === '' ? 'Choose a respawn map first' : 'No named person on that map'
        }
        onChange={setRespawnNpc}
        options={respawnNpcOptions}
        placeholder="The nurse, mom…"
        value={respawnNpc}
      />

      <label className="checkbox-label">
        <input
          checked={pinX}
          onChange={(changeEvent) => setPinX(changeEvent.target.checked)}
          type="checkbox"
        />
        Pin the respawn X
      </label>
      <input
        aria-label="Respawn X"
        disabled={!pinX}
        onChange={(changeEvent) => setRespawnX(changeEvent.target.value)}
        type="number"
        value={respawnX}
      />
      <label className="checkbox-label">
        <input
          checked={pinY}
          onChange={(changeEvent) => setPinY(changeEvent.target.checked)}
          type="checkbox"
        />
        Pin the respawn Y
      </label>
      <input
        aria-label="Respawn Y"
        disabled={!pinY}
        onChange={(changeEvent) => setRespawnY(changeEvent.target.value)}
        type="number"
        value={respawnY}
      />

      {previews !== null && (
        <section aria-label="Changes to apply" className="changeset-preview">
          <div className="changeset-preview__heading">
            <div>
              <span>Changes to apply</span>
              <strong>
                {previews.length} {previews.length === 1 ? 'change' : 'changes'}
              </strong>
            </div>
            <span>
              {previewFileCount} {previewFileCount === 1 ? 'file' : 'files'}
            </span>
          </div>
          <div className="changeset-preview__patches">
            {previews.flatMap((preview) =>
              (preview.files ?? []).map((file) => (
                <div className="changeset-preview__file" key={`${preview.id}:${file.path}`}>
                  <code title={file.path}>{file.path}</code>
                  <span>{file.summary}</span>
                  <code>
                    {file.byteDelta === 0
                      ? 'same size'
                      : `${file.byteDelta > 0 ? '+' : ''}${file.byteDelta} bytes`}
                  </code>
                </div>
              ))
            )}
          </div>
          <p className="crud-command-note">
            <code>heal_locations.h</code> and the constants header are generated from this JSON, so
            they are not in this list — the next build writes them from what this change leaves
            behind.
          </p>
          {previewBlocked && (
            <p>
              {previews
                .filter((entry) => !entry.canApply)
                .map((entry) => entry.blockedReason ?? 'That change could not be applied.')
                .join(' ')}
            </p>
          )}
        </section>
      )}

      <footer className="entity-editor-footer">
        <span>
          {problem ??
            (changeCount > 0 ? `${changeCount} unsaved ${changeCount === 1 ? 'change' : 'changes'}` : 'No changes')}
        </span>
        <div>
          <button
            className="button button--quiet"
            disabled={busy || changeCount === 0}
            onClick={resetAll}
            type="button"
          >
            Reset
          </button>
          {previews !== null ? (
            <button
              className="button button--primary"
              disabled={busy || previewBlocked}
              onClick={() => void apply()}
              type="button"
            >
              {busy ? 'Applying…' : 'Apply'}
            </button>
          ) : (
            <button
              className="button button--primary"
              disabled={busy || changeCount === 0}
              onClick={() => void reviewChanges()}
              type="button"
            >
              {busy ? 'Preparing…' : 'Review Changes'}
            </button>
          )}
        </div>
      </footer>

      <h2>Remove</h2>
      <p className="crud-command-note">
        The file&rsquo;s order is the enum, so taking this record out renumbers the{' '}
        {count - location.index - 1} {count - location.index - 1 === 1 ? 'record' : 'records'} after
        it. A script naming <code>{location.id}</code> follows the change; a save file stores the
        number and does not, so an existing save would respawn somewhere else.
      </p>
      {removeProblem !== null && <div className="error-card error-card--compact">{removeProblem}</div>}
      <div className="shops__actions">
        <button
          className="button button--quiet"
          disabled={removeBusy}
          onClick={() => void stageRemove()}
          type="button"
        >
          Preview removing {location.id}
        </button>
      </div>

      {removePreview !== null && (
        <HealPreviewCard
          busy={removeBusy}
          onApply={() => void applyRemove()}
          onDiscard={() => setRemovePreview(null)}
          preview={removePreview}
        />
      )}
    </>
  )
}

/**
 * A new record, appended.
 *
 * Appended and never inserted, because the constant is the position: putting a
 * record in the middle would renumber everything after it for no gain, and the
 * order in this file carries nothing else.
 */
function AddLocation({
  count,
  mapChoices,
  sessionId
}: {
  readonly count: number
  readonly mapChoices: readonly MapChoice[]
  readonly sessionId: string
}): React.JSX.Element {
  const [id, setId] = useState('')
  const [map, setMap] = useState('')
  const [x, setX] = useState('7')
  const [y, setY] = useState('1')
  const [respawnMap, setRespawnMap] = useState('')
  const [respawnNpc, setRespawnNpc] = useState('')
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [npcOptions, setNpcOptions] = useState<readonly FilterSelectOption<string>[]>([])

  useEffect(() => {
    if (respawnMap === '') {
      setNpcOptions([])
      return () => undefined
    }
    let canceled = false
    void loadNpcOptions(sessionId, mapChoices, respawnMap).then((options) => {
      if (!canceled) setNpcOptions(options)
    })
    return () => {
      canceled = true
    }
  }, [sessionId, mapChoices, respawnMap])

  const mapOptions = useMemo(
    () => ensureOption(buildMapOptions(mapChoices), map, (value) => value),
    [mapChoices, map]
  )
  const respawnMapOptions = useMemo(() => {
    const base: FilterSelectOption<string>[] = [
      { value: '', label: 'None' },
      ...buildMapOptions(mapChoices)
    ]
    return ensureOption(base, respawnMap, (value) => value)
  }, [mapChoices, respawnMap])
  const respawnNpcOptions = useMemo(() => {
    const base: FilterSelectOption<string>[] = [{ value: '', label: 'None' }, ...npcOptions]
    return ensureOption(base, respawnNpc, (value) => `${npcLabel(value)} · ${value}`)
  }, [npcOptions, respawnNpc])

  const stage = async (): Promise<void> => {
    const nextX = Number.parseInt(x, 10)
    const nextY = Number.parseInt(y, 10)
    if (id.trim() === '' || map.trim() === '') {
      setProblem('A new record needs both a constant and a map.')
      return
    }
    if (!Number.isInteger(nextX) || !Number.isInteger(nextY)) {
      setProblem('Both coordinates have to be whole numbers.')
      return
    }
    setBusy(true)
    setProblem(null)
    try {
      setPreview(
        await requireStudioApi().previewProjectHealLocationEdit({
          sessionId,
          edit: {
            kind: 'add',
            id: id.trim(),
            map: map.trim(),
            x: nextX,
            y: nextY,
            ...(respawnMap.trim() === '' ? {} : { respawnMap: respawnMap.trim() }),
            ...(respawnNpc.trim() === '' ? {} : { respawnNpc: respawnNpc.trim() })
          }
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
      setId('')
      setMap('')
    } catch (cause: unknown) {
      setProblem(cause instanceof Error ? cause.message : 'Applying the change failed.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <details>
      <summary>Add a heal location</summary>
      <p className="crud-command-note">
        It goes on the end and takes the constant <code>{count + 1}</code>. Nothing before it moves,
        so existing saves and scripts are unaffected — which is why this only ever appends.
      </p>

      {problem !== null && <div className="error-card error-card--compact">{problem}</div>}

      <label className="field-label">The new record&rsquo;s constant</label>
      <input
        aria-label="New heal location constant"
        onChange={(changeEvent) => setId(changeEvent.target.value)}
        placeholder="HEAL_LOCATION_EXAMPLE_TOWN"
        type="text"
        value={id}
      />
      <label className="field-label">Which map</label>
      <FilterSelect
        ariaLabel="New heal location map"
        onChange={setMap}
        options={mapOptions}
        placeholder="Example Town, MAP_EXAMPLE_TOWN…"
        value={map}
      />
      <label className="field-label">Tile</label>
      <input
        aria-label="New heal location X"
        onChange={(changeEvent) => setX(changeEvent.target.value)}
        type="number"
        value={x}
      />
      <input
        aria-label="New heal location Y"
        onChange={(changeEvent) => setY(changeEvent.target.value)}
        type="number"
        value={y}
      />
      <label className="field-label">Respawn map</label>
      <FilterSelect
        ariaLabel="New heal location respawn map"
        onChange={setRespawnMap}
        options={respawnMapOptions}
        placeholder="Example Town Pokémon Center 1F…"
        value={respawnMap}
      />
      <label className="field-label">Respawn NPC</label>
      <FilterSelect
        ariaLabel="New heal location respawn NPC"
        disabled={respawnMap === ''}
        emptyLabel={
          respawnMap === '' ? 'Choose a respawn map first' : 'No named person on that map'
        }
        onChange={setRespawnNpc}
        options={respawnNpcOptions}
        placeholder="The nurse…"
        value={respawnNpc}
      />
      <div className="shops__actions">
        <button className="button" disabled={busy} onClick={() => void stage()} type="button">
          Preview adding it
        </button>
      </div>

      {preview !== null && (
        <HealPreviewCard
          busy={busy}
          onApply={() => void apply()}
          onDiscard={() => setPreview(null)}
          preview={preview}
        />
      )}
    </details>
  )
}

function HealPreviewCard({
  busy,
  onApply,
  onDiscard,
  preview
}: {
  readonly busy: boolean
  readonly onApply: () => void
  readonly onDiscard: () => void
  readonly preview: ChangeSetPreview
}): React.JSX.Element {
  const files = preview.files ?? []
  return (
    <div className="card card--transaction">
      <header className="card-heading-row">
        <h2>{preview.title}</h2>
        <code>{preview.changedByteCount.toLocaleString()} bytes</code>
      </header>

      {files.length === 0 ? (
        <p className="crud-command-note">
          This change rewrites no file — the record already says what you asked for.
        </p>
      ) : (
        <ol className="learn__egg-moves">
          {files.map((entry) => (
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
      )}

      <p className="crud-command-note">
        <code>heal_locations.h</code> and the constants header are generated from this JSON, so they
        are not in this list and do not need to be — the next build writes them from what this
        change leaves behind.
      </p>

      {!preview.canApply && preview.blockedReason !== null && (
        <div className="error-card error-card--compact">{preview.blockedReason}</div>
      )}

      <div className="shops__actions">
        <button
          className="button button--primary"
          disabled={busy || !preview.canApply}
          onClick={onApply}
          type="button"
        >
          Apply
        </button>
        <button className="button button--quiet" disabled={busy} onClick={onDiscard} type="button">
          Discard
        </button>
      </div>
    </div>
  )
}

/** Underscores and spaces alike, so `oldale town` finds `MAP_OLDALE_TOWN`. */
function normalize(text: string): string {
  return text.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim()
}
