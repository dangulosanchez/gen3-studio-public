import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type {
  ChangeSetPreview,
  EncounterAreaKind,
  ProjectEncounterArea,
  ProjectEncounterEditRequest,
  EncounterVersion,
  ProjectEncounterEntry,
  ProjectEncounterSlot,
  ProjectEncountersView
} from '@gen3/contracts'
import { requireStudioApi } from '../studio-api'
import { useSessionState } from '../shell/session-state'
import { revealElement } from '../shell/reveal'
import { SpeciesPicker } from '@renderer/species/SpeciesPicker'
import { EncounterSprite } from '../map/MapPanels'

/**
 * What lives in the grass, in the water, under a rock and on a hook, as a
 * pokeemerald-expansion project declares it — and now what a person can change
 * about it.
 *
 * `src/data/wild_encounters.h` is *generated* from
 * `src/data/wild_encounters.json` by `tools/wild_encounters/`, so the JSON is
 * the source and every edit here is a source edit: staged as a change set,
 * shown as the files it rewrites, and applied only once somebody has looked at
 * it. Nothing on this panel writes without a preview on screen first.
 *
 * The list is of **headers**, not of maps, because that is what the file
 * declares and the difference is load-bearing. Altering Cave holds nine headers
 * at one map position, chosen at run time by a variable, and a panel keyed by
 * map would have to pick one of them and silently drop eight. Editing is keyed
 * the same way: a change names the header it is against, so editing the third
 * Altering Cave table leaves the other eight alone.
 *
 * Five things this panel takes care **not** to report as faults, because all
 * five are ordinary here. Editing does not change that: none of the five is a
 * thing the editor asks about, warns over, or quietly repairs on the way past.
 *
 * - **A map with no encounters at all.** Most maps are interiors. They simply
 *   have no header, so they are not in this list; their absence is the answer,
 *   not a read that came back short.
 * - **An area a map does not have.** A route with grass and no water declares
 *   `land_mons` and nothing else. The four kinds are what a map *may* have.
 *   Adding one is offered as an ordinary act, not as a fix for a gap.
 * - **An encounter rate of 0.** It is a number the file states, shown as
 *   stated, and a number the editor will write back. Deciding what the engine
 *   does with it is not this panel's job, so 0 is typed and staged like any
 *   other value rather than argued with.
 * - **Two headers that differ only in name.** 124 maps appear twice because a
 *   label containing `FireRed` or `LeafGreen` is wrapped in an `#ifdef` — one
 *   map's table for two of the three games this engine builds, not a duplicate
 *   to reconcile. The build filter separates them; neither is wrong.
 * - **A species the project's `species.h` does not resolve.** The symbol is
 *   what the file says, so the symbol is what the row shows. A name that
 *   resolves to nothing is worth seeing, not worth hiding behind Pokémon zero.
 *   The species box works the same way in both directions: what is typed is
 *   what is written, unresolved or not, because whether this project spells it
 *   `SPECIES_ZIGZAGOON` or something of its own is the project's business.
 *
 * Layout, class names and search behaviour follow `ProjectTrainersPanel`: the
 * two are the same shape — a filter, a long list, a detail pane — and a second
 * set of rules for one layout is how the two drift apart.
 */

/** Enough rows to browse, few enough that typing stays responsive. */
const VISIBLE_ROWS = 300

/** The four kinds, in words, for a heading. */
const KIND_LABELS: Record<EncounterAreaKind, string> = {
  land: 'Land',
  water: 'Water',
  rockSmash: 'Rock Smash',
  fishing: 'Fishing'
}

/**
 * The chip beside a row, when the header is not an ordinary Emerald one.
 *
 * Emerald is the Makefile's default and gets none — chipping the majority
 * identically says nothing. The other two are a different game.
 */
const VERSION_CHIPS: Record<EncounterVersion, string> = {
  emerald: '',
  firered: 'FRLG',
  leafgreen: 'FRLG'
}

const VERSION_LABELS: Record<EncounterVersion, string> = {
  emerald: 'Emerald',
  firered: 'FireRed',
  leafgreen: 'LeafGreen'
}

export function ProjectEncountersPanel({
  sessionId,
  version
}: {
  readonly sessionId: string | null
  readonly version: number
}): React.JSX.Element {
  const [view, setView] = useState<ProjectEncountersView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [scope, setScope] = useState<string>('all')
  const [build, setBuild] = useState<EncounterVersion | 'all'>('all')
  // Kept across a tab switch: the search, and (per project) the open entry.
  const [query, setQuery] = useSessionState('project.encounters.query', '')
  const [selectedKey, setSelectedKey] = useSessionState<string | null>(
    `project.encounters.selected:${sessionId ?? ''}`,
    null
  )
  // Held here rather than in the editor, because the editor is remounted on
  // every applied change and this preference should survive one.
  const [editing, setEditing] = useState(false)

  useEffect(() => {
    if (!sessionId) return () => undefined
    let canceled = false

    // `StudioApi` carries this now, so the call is an ordinary one — the
    // optional-bridge shim this panel was written against has come out.
    const reading = requireStudioApi().readProjectEncounters(sessionId)

    void reading
      .then((result) => {
        if (canceled) return
        setView(result)
        setError(null)
      })
      .catch((cause: unknown) => {
        if (!canceled) {
          setError(cause instanceof Error ? cause.message : 'Reading the wild encounters failed.')
        }
      })
    return () => {
      canceled = true
    }
  }, [sessionId, version])

  /**
   * One lowercased haystack per header, built when the read lands.
   *
   * It holds the map id and every species symbol twice: once with underscores
   * turned into spaces, and once with the separators taken out entirely. That
   * is what lets `route 101`, `route101` and `MAP_ROUTE101` all find the same
   * header, which is how a person actually types a map's name.
   */
  const haystacks = useMemo(() => {
    const index = new Map<string, string>()
    for (const entry of view?.entries ?? []) {
      const parts = [
        entry.map ?? '',
        entry.mapDirectory,
        entry.mapKey,
        entry.baseLabel,
        entry.groupLabel
      ]
      for (const area of entry.areas) {
        parts.push(area.type)
        for (const slot of area.slots) parts.push(slot.species)
      }
      const spaced = normalize(parts.join(' '))
      index.set(entry.key, `${spaced} ${spaced.replace(/ /g, '')}`)
    }
    return index
  }, [view])

  const matches = useMemo(() => {
    const entries = view?.entries ?? []
    const needle = normalize(query)
    return entries.filter((entry) => {
      if (scope !== 'all' && entry.groupLabel !== scope) return false
      if (build !== 'all' && entry.version !== build) return false
      if (needle === '') return true
      const hay = haystacks.get(entry.key) ?? ''
      return hay.includes(needle) || hay.includes(needle.replace(/ /g, ''))
    })
  }, [build, haystacks, query, scope, view])

  // The detail follows the list: a selection the current search excludes gives
  // way to the first match rather than lingering beside results it is not in.
  const selected = useMemo(
    () => matches.find((entry) => entry.key === selectedKey) ?? matches[0] ?? null,
    [matches, selectedKey]
  )

  // The open entry stays in sight: on coming back from another tab, and when
  // a search or a jump from elsewhere lands on one far down the list.
  const listRef = useRef<HTMLOListElement | null>(null)
  useEffect(() => {
    revealElement(listRef.current?.querySelector('.shops__entry--active'))
  }, [selected?.key])

  const totals = useMemo(() => countTotals(view?.entries ?? []), [view])

  if (!sessionId) {
    return (
      <div className="entity-empty-state">
        <p>Open a pokeemerald-expansion project to see the wild Pokémon its maps declare.</p>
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

  const buildCounts = countBuilds(view?.entries ?? [])

  return (
    <div className="learn">
      <div className="panel-heading">
        <h2>Wild Encounters</h2>
        <p className="crud-command-note">
          {view === null
            ? 'Reading wild_encounters.json…'
            : `${totals.entries.toLocaleString()} headers over ${totals.maps.toLocaleString()} maps, ${totals.areas.toLocaleString()} areas and ${totals.slots.toLocaleString()} slots. src/data/wild_encounters.h is generated from this file, so this is the source rather than the build output, and an edit here is an edit to the source.`}
        </p>
      </div>

      {error !== null && <div className="error-card error-card--compact">{error}</div>}

      {view !== null && view.unresolvedSpecies.length > 0 && (
        // Worth a card because it is invisible otherwise: an unresolved species
        // reaches the game as Pokémon zero, which looks like an empty slot.
        <div className="error-card error-card--compact">
          {view.unresolvedSpecies.length === 1
            ? 'One species symbol in this file does not resolve against the project’s species.h: '
            : `${view.unresolvedSpecies.length} species symbols in this file do not resolve against the project’s species.h: `}
          {view.unresolvedSpecies.slice(0, 12).join(', ')}
          {view.unresolvedSpecies.length > 12 && ', …'}
        </div>
      )}

      {view === null ? (
        error === null ? (
          <p className="crud-command-note">Reading…</p>
        ) : null
      ) : view.entries.length === 0 ? (
        <div className="entity-empty-state">
          <strong>No wild encounters are declared.</strong>
          <p>
            {view.sourcePath} holds no headers. A project can be perfectly valid that way — nothing
            here is broken, there is simply nothing in the grass yet.
          </p>
        </div>
      ) : (
        <section className="card card--wide">
          <select
            aria-label="Which group"
            onChange={(changeEvent) => setScope(changeEvent.target.value)}
            value={scope}
          >
            <option value="all">All groups ({view.entries.length.toLocaleString()})</option>
            {view.groups.map((group) => (
              <option key={group.label} value={group.label}>
                {group.label} ({group.entryCount.toLocaleString()})
                {group.forMaps ? '' : ' — not keyed by map'}
              </option>
            ))}
          </select>

          <select
            aria-label="Which build"
            onChange={(changeEvent) =>
              setBuild(changeEvent.target.value as EncounterVersion | 'all')
            }
            value={build}
          >
            <option value="all">All builds ({view.entries.length.toLocaleString()})</option>
            <option value="emerald">Emerald ({buildCounts.emerald.toLocaleString()})</option>
            <option value="firered">FireRed ({buildCounts.firered.toLocaleString()})</option>
            <option value="leafgreen">LeafGreen ({buildCounts.leafgreen.toLocaleString()})</option>
          </select>

          <input
            aria-label="Search encounters"
            className="learn__search"
            onChange={(changeEvent) => setQuery(changeEvent.target.value)}
            placeholder="Route 119, MAP_PETALBURG_WOODS, SPECIES_SURSKIT"
            type="search"
            value={query}
          />

          <p className="crud-command-note">
            The map, the header label and every species in it are all searched — underscores and
            spaces are treated alike, so <code>route 101</code> finds <code>MAP_ROUTE101</code>.{' '}
            {matches.length > VISIBLE_ROWS
              ? `Showing ${VISIBLE_ROWS} of ${matches.length.toLocaleString()} matches — narrow the search to see the rest.`
              : `${matches.length.toLocaleString()} ${matches.length === 1 ? 'match' : 'matches'}.`}
          </p>

          <div className="learn__layout">
            <ol className="learn__species" ref={listRef}>
              {matches.slice(0, VISIBLE_ROWS).map((entry) => {
                const chip = VERSION_CHIPS[entry.version]
                return (
                  <li key={entry.key}>
                    <button
                      className={
                        entry.key === selected?.key
                          ? 'shops__entry shops__entry--active'
                          : 'shops__entry'
                      }
                      onClick={() => setSelectedKey(entry.key)}
                      type="button"
                    >
                      <span className="shops__entry-name" title={entry.map ?? entry.baseLabel}>
                        {/* The map named the way the map editor names it. The
                            constant alone meant reading MAP_ROUTE101 to pick a
                            row, and two headers on one map — day and night —
                            read as the same row twice. */}
                        {entry.mapDirectory !== ''
                          ? `${entry.mapDirectory}${entry.mapKey !== '' ? ` · ${entry.mapKey}` : ''}`
                          : (entry.map ?? entry.baseLabel)}
                      </span>
                      <span className="shops__entry-meta">
                        {chip !== '' && <span className="shops__kind">{chip}</span>}
                        {describeAreas(entry)}
                      </span>
                      <span className="shops__entry-meta">
                        {entry.baseLabel}
                        {entry.timeOfDay !== null ? ` · ${entry.timeOfDay}` : ''}
                      </span>
                    </button>
                  </li>
                )
              })}
              {matches.length === 0 && (
                <li className="crud-command-note">Nothing here matches that.</li>
              )}
            </ol>

            <div className="learn__detail">
              {selected === null ? (
                <div className="entity-empty-state">
                  <strong>Pick a header.</strong>
                  <p>
                    Only maps that declare wild Pokémon are listed. Most maps are interiors and have
                    none at all, which is why the list is far shorter than the map tree.
                  </p>
                </div>
              ) : (
                <EntryDetail
                  editing={editing}
                  entry={selected}
                  fields={view.fields}
                  onToggleEditing={() => setEditing((current) => !current)}
                  sessionId={sessionId}
                  version={version}
                />
              )}
            </div>
          </div>

          <details>
            <summary>Slot distribution</summary>
            <p className="crud-command-note">
              The <code>fields</code> block every header in the file is generated against: how many
              slots each kind has, what each slot&apos;s chance is, and — for fishing — which rod
              owns it. Emerald compiles these thresholds into its code, so a project that states
              them is stating something a ROM cannot be asked.
            </p>
            <ol className="learn__egg-moves">
              {view.fields.map((field) => (
                <li key={field.type}>
                  <div>
                    <strong>{field.kind === null ? field.type : KIND_LABELS[field.kind]}</strong>{' '}
                    <span className="learn__count">
                      {field.rates.length} {field.rates.length === 1 ? 'slot' : 'slots'}
                    </span>
                  </div>
                  <div className="crud-command-note">
                    {field.rates
                      .map((rate, slot) => describeSlotShare(rate, field.groups[slot]))
                      .join(' · ')}
                  </div>
                </li>
              ))}
            </ol>
            <p className="crud-command-note">
              Read from <code>{view.sourcePath}</code>.
            </p>
          </details>
        </section>
      )}
    </div>
  )
}

function EntryDetail({
  editing,
  entry,
  fields,
  onToggleEditing,
  sessionId,
  version
}: {
  readonly editing: boolean
  readonly entry: ProjectEncounterEntry
  readonly fields: ProjectEncountersView['fields']
  readonly onToggleEditing: () => void
  readonly sessionId: string
  readonly version: number
}): React.JSX.Element {
  return (
    <>
      <header className="card-heading-row">
        <h2>{entry.map ?? entry.baseLabel}</h2>
        <code>{entry.baseLabel}</code>
      </header>

      <p className="crud-command-note">
        Header {entry.index} of <code>{entry.groupLabel}</code>.{' '}
        {entry.version === 'emerald'
          ? 'Compiled into the Emerald build.'
          : `Compiled only into the ${VERSION_LABELS[entry.version]} build — its label names the game, so the header sits behind an #ifdef.`}{' '}
        Edits are against this header alone: this file is the source <code>wild_encounters.h</code>{' '}
        is generated from, and a map can hold more than one header.
      </p>

      <dl className="facts">
        <div>
          <dt>Map</dt>
          {/* A frontier header names no map, and the generator gives it a
              synthetic position instead. Reading a map id there would invent one. */}
          <dd>{entry.map ?? 'not keyed by a map'}</dd>
        </div>
        <div>
          <dt>Build</dt>
          <dd>{VERSION_LABELS[entry.version]}</dd>
        </div>
        <div>
          <dt>Areas</dt>
          <dd>{entry.areas.length}</dd>
        </div>
        {entry.timeOfDay !== null && (
          <div>
            <dt>Time of day</dt>
            <dd>
              {entry.timeOfDay} — one of several tables for {entry.sharedLabel}
            </dd>
          </div>
        )}
      </dl>

      {entry.areas.length === 0 ? (
        <p className="crud-command-note">
          This header declares no areas. It is a position in the table with nothing in the grass,
          not a row that failed to read.
        </p>
      ) : (
        entry.areas.map((area) => <AreaDetail area={area} key={area.type} />)
      )}

      <div className="shops__actions">
        <button className="button button--quiet" onClick={onToggleEditing} type="button">
          {editing ? 'Close the editor' : 'Edit this header'}
        </button>
      </div>

      {editing && (
        // Remounted whenever the header or the document changes, which is what
        // retires a half-typed draft: the draft belongs to the record it was
        // made against, and after an apply the record has moved on.
        <EncounterEditor
          entry={entry}
          fields={fields}
          key={`${entry.key}:${version}`}
          sessionId={sessionId}
        />
      )}
    </>
  )
}

/**
 * The weights a slot's chance is out of — its rod's, not the area's.
 *
 * Fishing is the reason. Its ten slots are three separate distributions, one
 * per rod, each summing to 100; adding them together would say a 70% Old Rod
 * slot is `70 of 300`, which is true of nothing the player can do. Every other
 * kind has one ungrouped distribution, and this comes out as its total.
 *
 * Shared by the read view and the editor on purpose. The editor names a slot
 * by its share while you are choosing which one to change, and a second
 * summing rule for the same number is how the two would come to disagree.
 */
function rodTotals(area: ProjectEncounterArea): Map<string, number> {
  const totals = new Map<string, number>()
  for (const slot of area.slots) {
    const key = slot.group ?? ''
    totals.set(key, (totals.get(key) ?? 0) + slot.weight)
  }
  return totals
}

function AreaDetail({ area }: { readonly area: ProjectEncounterArea }): React.JSX.Element {
  const totals = rodTotals(area)

  return (
    <section>
      <h3>
        {area.kind === null ? area.type : KIND_LABELS[area.kind]}{' '}
        <span className="learn__count">
          {area.slots.length} {area.slots.length === 1 ? 'slot' : 'slots'}
        </span>
      </h3>
      <p className="crud-command-note">
        {/* The number as the file states it, and nothing read into it: an
            encounter rate is the project's own value, not a grade. */}
        Encounter rate {area.encounterRate}. <code>{area.type}</code>
      </p>

      {area.slots.length === 0 ? (
        <p className="crud-command-note">No slots are listed for this area.</p>
      ) : (
        <div className="encounter-rows">
          {/* The same row the map editor's Wild Pokémon panel draws. This used
              a learnset's egg-move list, which is why the spacing read as a
              different application and why nothing had a picture. */}
          {area.slots.map((slot) => (
            <div className="encounter-row" key={slot.slot}>
              <span className="overview-datum">
                {slot.group ? (
                  <span className="encounter-group">{slot.group}</span>
                ) : (
                  `Slot ${slot.slot}`
                )}
              </span>
              <span className="encounter-species">
                <EncounterSprite name={slot.speciesName} source={slot.speciesSprite} />
                {slot.speciesName}
              </span>
              <span className="overview-datum">{describeLevels(slot)}</span>
              <span className="encounter-weight">
                <i style={{ width: `${slot.weight * 2}px` }} />
                {describeSlotShare(slot.weight, null, totals.get(slot.group ?? '') ?? 0)}
              </span>
              {slot.speciesNumber === null ? (
                <span
                  className="workbench-error"
                  title="The project’s species.h does not declare this symbol, so the built ROM would read it as Pokémon zero"
                >
                  unresolved
                </span>
              ) : null}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

/** `Lv 5` when the two levels agree, a range when they do not. */
function describeLevels(slot: ProjectEncounterSlot): string {
  return slot.minLevel === slot.maxLevel
    ? `Lv ${slot.minLevel}`
    : `Lv ${slot.minLevel}–${slot.maxLevel}`
}

/**
 * A slot's chance, as a percentage only when the weights really do sum to 100.
 *
 * The distribution is the project's to declare, and a file whose rates add to
 * anything else would be misdescribed by a percent sign. Showing `12 of 90`
 * there is longer and true.
 */
function describeSlotShare(weight: number, group: string | null, total = 100): string {
  const share = total === 100 ? `${weight}%` : `${weight} of ${total}`
  return group === null ? share : `${share} ${group}`
}

/** The kinds a header has, as a line for its row. */
function describeAreas(entry: ProjectEncounterEntry): string {
  if (entry.areas.length === 0) return 'no areas'
  return entry.areas
    .map((area) => (area.kind === null ? area.type : KIND_LABELS[area.kind]))
    .join(', ')
}

function normalize(text: string): string {
  return text
    .toLowerCase()
    .replace(/[_\s]+/g, ' ')
    .trim()
}

function countTotals(entries: readonly ProjectEncounterEntry[]): {
  readonly entries: number
  readonly maps: number
  readonly areas: number
  readonly slots: number
} {
  const maps = new Set<string>()
  let areas = 0
  let slots = 0
  for (const entry of entries) {
    if (entry.map !== null) maps.add(entry.map)
    for (const area of entry.areas) {
      areas += 1
      slots += area.slots.length
    }
  }
  return { entries: entries.length, maps: maps.size, areas, slots }
}

function countBuilds(entries: readonly ProjectEncounterEntry[]): Record<EncounterVersion, number> {
  const counts: Record<EncounterVersion, number> = { emerald: 0, firered: 0, leafgreen: 0 }
  for (const entry of entries) counts[entry.version] += 1
  return counts
}

/* ------------------------------------------------------------------ *
 * Editing
 * ------------------------------------------------------------------ */

/** One act per preview, so a staged change describes one thing. */
type EncounterEdit = ProjectEncounterEditRequest['edit']

/**
 * The write side of the panel, for one header.
 *
 * Everything here is per header rather than per map, because that is what the
 * request takes and what the file holds: `entryKey` names the one table being
 * rewritten, and the eight other Altering Cave headers at the same map position
 * are untouched by it.
 *
 * Mounted with a key of header plus document version, so a draft never outlives
 * the record it was typed against and no effect has to reach in and clear it.
 */
function EncounterEditor({
  entry,
  fields,
  sessionId
}: {
  readonly entry: ProjectEncounterEntry
  readonly fields: ProjectEncountersView['fields']
  readonly sessionId: string
}): React.JSX.Element {
  const [areaType, setAreaType] = useState(entry.areas[0]?.type ?? '')
  const [addType, setAddType] = useState('')
  // A new table has to be filled, so these three travel with the type. The
  // species has no default on purpose: the tool does not decide what lives
  // somewhere, and an empty box is what asking looks like.
  const [addSpecies, setAddSpecies] = useState('')
  const [addMinLevel, setAddMinLevel] = useState('2')
  const [addMaxLevel, setAddMaxLevel] = useState('2')
  const [preview, setPreview] = useState<ChangeSetPreview | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // Derived rather than corrected in an effect: a selection the header no
  // longer has falls back to its first area, and the state is left alone.
  const area =
    entry.areas.find((candidate) => candidate.type === areaType) ?? entry.areas[0] ?? null

  /**
   * The types this header could gain, from the file's own `fields` block.
   *
   * An area a map lacks is ordinary, not a gap — so this is a list of what is
   * addable, offered without a word about what is absent. The `fields` block is
   * the only authority on what a type may be called: it is what the generator
   * reads, so a type not in it is a type the build would not know.
   */
  const addable = fields.filter(
    (field, at) =>
      !entry.areas.some((candidate) => candidate.type === field.type) &&
      // One row per type. The `fields` block is declared per group, so a file
      // whose groups declare the same type twice would otherwise offer it twice
      // and hand React two options under one key.
      fields.findIndex((earlier) => earlier.type === field.type) === at
  )
  const addChoice = addable.some((field) => field.type === addType)
    ? addType
    : (addable[0]?.type ?? '')

  const stage = useCallback(
    async (edit: EncounterEdit): Promise<void> => {
      setBusy(true)
      setProblem(null)
      try {
        const result = await requireStudioApi().previewProjectEncounterEdit({
          sessionId,
          // The header, not the map: the key the read view gave this row.
          entryKey: entry.key,
          edit
        })
        setPreview(result)
      } catch (cause: unknown) {
        setPreview(null)
        setProblem(cause instanceof Error ? cause.message : 'Preparing the change failed.')
      } finally {
        setBusy(false)
      }
    },
    [entry.key, sessionId]
  )

  const apply = useCallback(async (): Promise<void> => {
    if (preview === null) return
    setBusy(true)
    try {
      await requireStudioApi().applyChangeSet(sessionId, preview.id)
      // The applied change bumps the document version, which remounts this
      // editor with fresh drafts; clearing here is the same result without a
      // second source of truth.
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
        <h2>Edit</h2>
        <code>{entry.baseLabel}</code>
      </header>

      <p className="crud-command-note">
        Nothing here is written until a preview is on screen and you apply it. A preview says which
        files it rewrites and how many bytes it moves; until then, this is a draft and the JSON on
        disk still says what it said.
      </p>

      {problem !== null && <div className="error-card error-card--compact">{problem}</div>}

      <h2>An area</h2>
      {area === null ? (
        <p className="crud-command-note">
          This header declares no areas, so there is no rate and no slot to change. Adding one below
          is how it gets its first.
        </p>
      ) : (
        <>
          <label className="field-label">
            Which area <em>{entry.areas.length} on this header</em>
          </label>
          <select
            aria-label="Which area to edit"
            onChange={(changeEvent) => setAreaType(changeEvent.target.value)}
            value={area.type}
          >
            {entry.areas.map((candidate) => (
              <option key={candidate.type} value={candidate.type}>
                {candidate.kind === null ? candidate.type : KIND_LABELS[candidate.kind]} —{' '}
                {candidate.type} ({candidate.slots.length}{' '}
                {candidate.slots.length === 1 ? 'slot' : 'slots'})
              </option>
            ))}
          </select>

          {/* Keyed by the type, so switching areas gives the boxes below the
              new area's own values rather than the last one's. */}
          <AreaEditor
            area={area}
            busy={busy}
            key={area.type}
            onProblem={setProblem}
            onStage={(edit) => void stage(edit)}
            sessionId={sessionId}
          />
        </>
      )}

      <h2>Add an area</h2>
      {addable.length === 0 ? (
        <p className="crud-command-note">
          {fields.length === 0
            ? 'This file declares no fields block, so there is no list of types to add from. That is the file’s own shape rather than a read that came back short.'
            : 'This header already declares every type the file’s fields block names, so there is nothing left to add.'}
        </p>
      ) : (
        <>
          <p className="crud-command-note">
            A map without water is not a map missing its water — most routes declare one kind and no
            more. This adds a type this header does not have, filled to the slot count its{' '}
            <code>fields</code> entry declares — every slot the same, for you to edit.
          </p>
          <p className="crud-command-note">
            A new table cannot be empty. The engine picks a slot number before it looks at the
            table, so one with no entries compiles and reads past its end in game.
          </p>
          <label className="field-label">
            Which type <em>{addable.length} not on this header</em>
          </label>
          <select
            aria-label="Which area to add"
            onChange={(changeEvent) => setAddType(changeEvent.target.value)}
            value={addChoice}
          >
            {addable.map((field) => (
              <option key={field.type} value={field.type}>
                {field.kind === null ? field.type : KIND_LABELS[field.kind]} — {field.type} (
                {field.rates.length} {field.rates.length === 1 ? 'slot' : 'slots'})
              </option>
            ))}
          </select>
          <label className="field-label">
            Which Pokémon fills it <em>written as the file spells it, SPECIES_ZIGZAGOON</em>
          </label>
          <SpeciesPicker
            ariaLabel="Choose the species to fill the new area with"
            emptyLabel="Browse Pokémon…"
            onChange={(chosen) => chosen.constant && setAddSpecies(chosen.constant)}
            sessionId={sessionId}
            value={addSpecies.trim()}
          />
          <input
            aria-label="Species to fill the new area with"
            onChange={(changeEvent) => setAddSpecies(changeEvent.target.value)}
            placeholder="SPECIES_ZIGZAGOON"
            type="text"
            value={addSpecies}
          />
          <label className="field-label">Levels</label>
          <input
            aria-label="Minimum level for the new area"
            onChange={(changeEvent) => setAddMinLevel(changeEvent.target.value)}
            type="number"
            value={addMinLevel}
          />
          <input
            aria-label="Maximum level for the new area"
            onChange={(changeEvent) => setAddMaxLevel(changeEvent.target.value)}
            type="number"
            value={addMaxLevel}
          />
          <div className="shops__actions">
            <button
              className="button"
              disabled={busy || addChoice === '' || addSpecies.trim() === ''}
              onClick={() =>
                void stage({
                  kind: 'add-area',
                  area: addChoice,
                  species: addSpecies.trim(),
                  minLevel: Number(addMinLevel) || 2,
                  maxLevel: Number(addMaxLevel) || 2
                })
              }
              type="button"
            >
              Preview adding {addChoice}
            </button>
          </div>
          {addSpecies.trim() === '' ? (
            <p className="crud-command-note">
              A species is required. The tool does not choose what lives somewhere.
            </p>
          ) : null}
        </>
      )}

      {preview !== null && (
        <EncounterPreviewCard
          busy={busy}
          onApply={() => void apply()}
          onDiscard={() => setPreview(null)}
          preview={preview}
        />
      )}
    </>
  )
}

/**
 * One area: its encounter rate, its slots, and taking the whole area out.
 *
 * The boxes start on what the file says rather than empty. There is no third
 * state to keep apart here — a slot in this format always has a species and two
 * levels, and an area always has a rate — so a prefilled box is the honest
 * control, and only the boxes that end up differing from the file are sent.
 */
function AreaEditor({
  area,
  busy,
  onProblem,
  onStage,
  sessionId
}: {
  readonly area: ProjectEncounterArea
  readonly busy: boolean
  readonly onProblem: (problem: string | null) => void
  readonly onStage: (edit: EncounterEdit) => void
  readonly sessionId: string
}): React.JSX.Element {
  const [rateText, setRateText] = useState(String(area.encounterRate))
  const [slotIndex, setSlotIndex] = useState(0)

  const slot = area.slots[slotIndex] ?? area.slots[0] ?? null
  const totals = rodTotals(area)

  const previewRate = (): void => {
    const problems: string[] = []
    const value = wholeNumber(rateText, 'The encounter rate', problems)
    if (value === null) {
      onProblem(problems.join(' '))
      return
    }
    // Zero passes straight through. It is a value the file states, and what
    // the engine makes of it is not decided here.
    onStage({ kind: 'rate', area: area.type, encounterRate: value })
  }

  return (
    <>
      <label className="field-label">
        Encounter rate <em>{area.encounterRate}</em>
      </label>
      <input
        aria-label="Encounter rate"
        onChange={(changeEvent) => setRateText(changeEvent.target.value)}
        type="number"
        value={rateText}
      />
      <div className="crud-command-note">
        The file’s own number for <code>{area.type}</code>, written back as typed — 0 included,
        because 0 is a number this file is allowed to say.
      </div>
      <div className="shops__actions">
        <button className="button" disabled={busy} onClick={previewRate} type="button">
          Preview the rate
        </button>
        <button
          className="button button--quiet"
          disabled={busy}
          onClick={() => setRateText(String(area.encounterRate))}
          type="button"
        >
          Back to {area.encounterRate}
        </button>
      </div>

      <h2>A slot</h2>
      {slot === null ? (
        <p className="crud-command-note">
          This area lists no slots, so there is nothing in it to change.
        </p>
      ) : (
        <>
          <label className="field-label">
            Which slot{' '}
            <em>
              {area.slots.length} in {area.type}
            </em>
          </label>
          <select
            aria-label="Which slot to edit"
            onChange={(changeEvent) => setSlotIndex(Number(changeEvent.target.value))}
            value={area.slots.indexOf(slot)}
          >
            {area.slots.map((candidate, at) => (
              <option key={candidate.slot} value={at}>
                {candidate.slot} — {candidate.speciesName} ({describeLevels(candidate)}){' '}
                {/* Per rod, not per area: a 70% Old Rod slot is 70 of that
                    rod's 100, and never 70 of the ten slots' 300. */}
                {describeSlotShare(
                  candidate.weight,
                  candidate.group,
                  totals.get(candidate.group ?? '') ?? 0
                )}
              </option>
            ))}
          </select>

          {/* Keyed by the slot, so picking another one shows that one's
              species and levels rather than the previous slot's typing. */}
          <SlotEditor
            area={area}
            busy={busy}
            key={slot.slot}
            onProblem={onProblem}
            onStage={onStage}
            sessionId={sessionId}
            slot={slot}
          />
        </>
      )}

      <h2>Remove this area</h2>
      <p className="crud-command-note">
        Takes <code>{area.type}</code> off this header and nothing else — the other{' '}
        {area.slots.length === 1 ? 'slot goes' : 'slots go'} with it, and every other header on this
        map keeps its own.
      </p>
      <div className="shops__actions">
        <button
          className="button button--danger"
          disabled={busy}
          onClick={() => onStage({ kind: 'remove-area', area: area.type })}
          type="button"
        >
          Preview removing {area.type}
        </button>
      </div>
    </>
  )
}

/**
 * One slot's species and level range.
 *
 * Only the boxes that differ from the file are sent, so staging after changing
 * the species alone asks for exactly that and leaves the levels out of the
 * request entirely.
 */
function SlotEditor({
  area,
  busy,
  onProblem,
  onStage,
  sessionId,
  slot
}: {
  readonly area: ProjectEncounterArea
  readonly busy: boolean
  readonly onProblem: (problem: string | null) => void
  readonly onStage: (edit: EncounterEdit) => void
  readonly sessionId: string
  readonly slot: ProjectEncounterSlot
}): React.JSX.Element {
  const [species, setSpecies] = useState(slot.species)
  const [minLevel, setMinLevel] = useState(String(slot.minLevel))
  const [maxLevel, setMaxLevel] = useState(String(slot.maxLevel))

  const previewSlot = (): void => {
    const problems: string[] = []
    const changes: { species?: string; minLevel?: number; maxLevel?: number } = {}

    // Trimmed at the edges only. What is inside is the project's vocabulary and
    // none of this panel's business: whether the symbol resolves against its
    // species.h is a thing to see in the read view, not a thing to refuse here.
    const typed = species.trim()
    if (typed === '') {
      problems.push('A slot needs a species symbol — write the one the file should say.')
    } else if (typed !== slot.species) {
      changes.species = typed
    }

    const min = wholeNumber(minLevel, 'The minimum level', problems)
    if (min !== null && min !== slot.minLevel) changes.minLevel = min
    const max = wholeNumber(maxLevel, 'The maximum level', problems)
    if (max !== null && max !== slot.maxLevel) changes.maxLevel = max

    if (problems.length > 0) {
      onProblem(problems.join(' '))
      return
    }
    if (Object.keys(changes).length === 0) {
      onProblem('Nothing to preview — this slot still says exactly what the file says.')
      return
    }
    onStage({ kind: 'slot', area: area.type, slot: slot.slot, changes })
  }

  return (
    <>
      <label className="field-label">
        {/* The name leads, and the constant stays because the field below takes
            a constant — this is the one place the symbol is the vocabulary you
            are about to type, not jargon standing in for a Pokémon. */}
        Species <em>{slot.speciesName}</em>
        {slot.speciesName !== slot.species ? <code>{slot.species}</code> : null}
      </label>
      <SpeciesPicker
        ariaLabel="Choose the slot species"
        emptyLabel="Browse Pokémon…"
        onChange={(chosen) => chosen.constant && setSpecies(chosen.constant)}
        sessionId={sessionId}
        value={species.trim()}
      />
      <input
        aria-label="Slot species"
        onChange={(changeEvent) => setSpecies(changeEvent.target.value)}
        placeholder="SPECIES_ZIGZAGOON"
        type="text"
        value={species}
      />
      <div className="crud-command-note">
        Written as typed.{' '}
        {slot.speciesNumber === null
          ? 'What the file says now does not resolve against this project’s species.h, which is worth seeing rather than correcting — the symbol reaches the file either way.'
          : `What the file says now is #${slot.speciesNumber}.`}
      </div>

      <label className="field-label">
        Lowest level <em>{slot.minLevel}</em>
      </label>
      <input
        aria-label="Slot minimum level"
        onChange={(changeEvent) => setMinLevel(changeEvent.target.value)}
        type="number"
        value={minLevel}
      />

      <label className="field-label">
        Highest level <em>{slot.maxLevel}</em>
      </label>
      <input
        aria-label="Slot maximum level"
        onChange={(changeEvent) => setMaxLevel(changeEvent.target.value)}
        type="number"
        value={maxLevel}
      />

      <div className="crud-command-note">
        The two levels are sent as typed, in either order — the file is free to say what it says,
        and the one place that decides what a range means is the generator.
      </div>

      <div className="shops__actions">
        <button className="button" disabled={busy} onClick={previewSlot} type="button">
          Preview this slot
        </button>
        <button
          className="button button--quiet"
          disabled={busy}
          onClick={() => {
            setSpecies(slot.species)
            setMinLevel(String(slot.minLevel))
            setMaxLevel(String(slot.maxLevel))
            onProblem(null)
          }}
          type="button"
        >
          Back to what the file says
        </button>
      </div>
    </>
  )
}

/** The staged change set: the files it rewrites, what blocks it, and Apply. */
function EncounterPreviewCard({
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
          This change rewrites no file — the header already says what you asked for.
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
        <code>wild_encounters.h</code> is generated from the JSON, so it is not in this list and
        does not need to be — the next build writes it from what this change leaves behind.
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

/**
 * A typed whole number, or null with a complaint filed.
 *
 * Parsing and the request's own bounds, and nothing beyond them: the contract
 * takes a non-negative integer for a rate and for both levels, so a decimal is
 * worth saying out loud here rather than sending on to be refused by a schema.
 * Whether the number is a *sensible* level is the project's business, so a
 * level of 1 and a level of 100 pass alike.
 */
function wholeNumber(text: string, label: string, problems: string[]): number | null {
  const trimmed = text.trim()
  const value = Number(trimmed)
  if (trimmed === '' || !Number.isInteger(value)) {
    problems.push(`${label} needs a whole number.`)
    return null
  }
  if (value < 0) {
    problems.push(`${label} cannot be negative.`)
    return null
  }
  return value
}
