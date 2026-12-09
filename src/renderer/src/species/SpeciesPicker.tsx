import type { SpeciesRosterEntry } from '@gen3/contracts'
import React from 'react'
import { requireStudioApi } from '@renderer/studio-api'
import { useRomGraphics } from '@renderer/trainers/rom-graphics'
import {
  DEFAULT_FILTERS,
  SORT_LABELS,
  STAGE_LABELS,
  STAT_LABELS,
  filterRoster,
  rosterRows,
  rosterTypes,
  stageOf,
  typeColor,
  typeCounts,
  type RosterFilters,
  type RosterRow,
  type SortKey,
  type StageFilter
} from './species-roster-model'
import './species-picker.css'

/**
 * Choosing a Pokémon by what it is, not only by what it is called.
 *
 * Every species field used to be a name filter, which only helps someone who
 * already knows the name. Building a bird keeper's party starts from "flying
 * types, fully evolved, fast" -- so this opens a browser over the whole dex
 * with type chips, an evolution-stage filter and stat sorting, and remembers
 * the filters between opens: the second slot of that party starts where the
 * first left off.
 *
 * The value may be a species number or, where a project field states a
 * constant, the constant; `onChange` hands back the whole entry and the caller
 * writes whichever it stores.
 */

/** Per session: the last roster, shown at once while a fresh one is fetched. */
const rosters = new Map<string, readonly SpeciesRosterEntry[]>()
/** Shared by every picker, on purpose; see above. The query is not kept. */
let remembered: RosterFilters = DEFAULT_FILTERS
function remember(filters: RosterFilters): void {
  remembered = filters
}

function useSpeciesRoster(
  sessionId: string | null,
  refreshKey: number
): readonly SpeciesRosterEntry[] | null {
  const [, rerender] = React.useReducer((count: number) => count + 1, 0)
  React.useEffect(() => {
    if (!sessionId) return
    let live = true
    void requireStudioApi()
      .listSpeciesRoster(sessionId)
      .then((roster) => {
        rosters.set(sessionId, roster)
        if (live) rerender()
      })
      .catch(() => {
        // A document whose species table cannot be read keeps whatever it had;
        // the trigger still shows the value and the dialog says it is empty.
        if (!rosters.has(sessionId)) rosters.set(sessionId, [])
        if (live) rerender()
      })
    return () => {
      live = false
    }
  }, [sessionId, refreshKey])
  return sessionId ? (rosters.get(sessionId) ?? null) : null
}

function matches(entry: SpeciesRosterEntry, value: number | string): boolean {
  return typeof value === 'number' ? entry.id === value : entry.constant === value
}

export function TypePill({ type }: { readonly type: string }): React.JSX.Element {
  return (
    <span className="species-type" style={{ '--type': typeColor(type) } as React.CSSProperties}>
      {type}
    </span>
  )
}

export function SpeciesPicker({
  sessionId,
  value,
  onChange,
  ariaLabel,
  disabled = false,
  emptyLabel = 'Choose a Pokémon…',
  onNone
}: {
  readonly sessionId: string | null
  readonly value: number | string
  readonly onChange: (entry: SpeciesRosterEntry) => void
  readonly ariaLabel: string
  readonly disabled?: boolean
  /** Shown when the value names nothing in the roster (or nothing yet). */
  readonly emptyLabel?: string
  /** Offers "None" too, for a field where species 0 means empty. */
  readonly onNone?: () => void
}): React.JSX.Element {
  const dialogRef = React.useRef<HTMLDialogElement>(null)
  const [open, setOpen] = React.useState(false)
  const [opens, setOpens] = React.useState(0)
  const roster = useSpeciesRoster(sessionId, opens)
  const rows = React.useMemo(() => rosterRows(roster ?? []), [roster])
  const selected = rows.find((row) => matches(row.entry, value)) ?? null

  const show = (): void => {
    setOpen(true)
    setOpens((count) => count + 1)
    dialogRef.current?.showModal()
  }
  const close = (): void => dialogRef.current?.close()

  return (
    <>
      <button
        aria-haspopup="dialog"
        aria-label={ariaLabel}
        className="species-picker__trigger"
        disabled={disabled || !sessionId}
        onClick={show}
        type="button"
      >
        {selected ? (
          <>
            <span className="species-picker__trigger-name">
              {selected.name}
              <small>#{selected.entry.id}</small>
            </span>
            <span className="species-picker__trigger-types">
              {selected.types.map((type) => (
                <TypePill key={type} type={type} />
              ))}
            </span>
          </>
        ) : (
          <span className="species-picker__trigger-name">
            {typeof value === 'number' && value > 0 ? `#${value}` : emptyLabel}
          </span>
        )}
        <i aria-hidden="true">▾</i>
      </button>
      <dialog
        aria-label={ariaLabel}
        className="species-picker"
        onClick={(event) => {
          // A click on the backdrop lands on the dialog element itself.
          if (event.target === event.currentTarget) close()
        }}
        onClose={() => setOpen(false)}
        ref={dialogRef}
      >
        {open ? (
          <SpeciesBrowser
            loading={roster === null}
            onChoose={(entry) => {
              onChange(entry)
              close()
            }}
            onClose={close}
            onNone={
              onNone
                ? () => {
                    onNone()
                    close()
                  }
                : undefined
            }
            rows={rows}
            selectedId={selected?.entry.id ?? null}
            sessionId={sessionId}
          />
        ) : null}
      </dialog>
    </>
  )
}

const ROW_HEIGHT = 44
/** Enough to show any type's whole family; past it, narrowing is quicker than scrolling. */
const RENDER_CAP = 300

function SpeciesBrowser({
  rows,
  loading,
  selectedId,
  sessionId,
  onChoose,
  onClose,
  onNone
}: {
  readonly onNone: (() => void) | undefined
  readonly rows: readonly RosterRow[]
  readonly loading: boolean
  readonly selectedId: number | null
  readonly sessionId: string | null
  readonly onChoose: (entry: SpeciesRosterEntry) => void
  readonly onClose: () => void
}): React.JSX.Element {
  const [filters, setFiltersState] = React.useState<RosterFilters>({
    ...remembered,
    query: ''
  })
  const [activeIndex, setActiveIndex] = React.useState(0)
  const [scrollTop, setScrollTop] = React.useState(0)
  const listRef = React.useRef<HTMLDivElement>(null)
  const setFilters = (next: RosterFilters): void => {
    remember(next)
    setFiltersState(next)
    setActiveIndex(0)
    listRef.current?.scrollTo({ top: 0 })
  }

  const types = React.useMemo(() => rosterTypes(rows), [rows])
  const results = React.useMemo(() => filterRoster(rows, filters), [rows, filters])
  const counts = React.useMemo(() => typeCounts(rows, filters), [rows, filters])
  const shown = results.slice(0, RENDER_CAP)
  const active = shown[activeIndex] ?? null

  // Pictures for the rows in view and the one being looked at -- the list is
  // a fixed row height, so which rows are in view is arithmetic.
  const firstVisible = Math.floor(scrollTop / ROW_HEIGHT)
  const wantedIds = shown.slice(firstVisible, firstVisible + 16).map((row) => row.entry.id)
  if (active) wantedIds.push(active.entry.id)
  const graphics = useRomGraphics(sessionId, 0, {
    speciesIds: wantedIds,
    itemIds: [],
    portraitIds: []
  })

  const move = (delta: number): void => {
    if (shown.length === 0) return
    const next = Math.max(0, Math.min(shown.length - 1, activeIndex + delta))
    setActiveIndex(next)
    listRef.current?.children[next]?.scrollIntoView({ block: 'nearest' })
  }
  const toggleType = (type: string): void =>
    setFilters({
      ...filters,
      types: filters.types.includes(type)
        ? filters.types.filter((chosen) => chosen !== type)
        : [...filters.types, type]
    })
  const filtered = filters.query !== '' || filters.types.length > 0 || filters.stage !== 'any'

  return (
    <div className="species-picker__body">
      <header className="species-picker__toolbar">
        <input
          aria-label="Search Pokémon"
          autoFocus
          onChange={(event) => setFilters({ ...filters, query: event.target.value })}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              move(event.key === 'ArrowDown' ? 1 : -1)
            } else if (event.key === 'PageDown' || event.key === 'PageUp') {
              event.preventDefault()
              move(event.key === 'PageDown' ? 8 : -8)
            } else if (event.key === 'Enter' && active) {
              event.preventDefault()
              onChoose(active.entry)
            }
          }}
          placeholder="Name, number, type or ability — e.g. “flying intimidate”"
          type="search"
          value={filters.query}
        />
        <label className="species-picker__sort">
          Sort
          <select
            onChange={(event) => setFilters({ ...filters, sort: event.target.value as SortKey })}
            value={filters.sort}
          >
            {Object.entries(SORT_LABELS).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {onNone ? (
          <button className="species-picker__none" onClick={onNone} type="button">
            None
          </button>
        ) : null}
        <button
          aria-label="Close"
          className="species-picker__close"
          onClick={onClose}
          type="button"
        >
          ×
        </button>
      </header>

      <div aria-label="Filter by type" className="species-picker__types" role="group">
        {types.map((type) => {
          const on = filters.types.includes(type)
          const count = counts.get(type) ?? 0
          return (
            <button
              aria-pressed={on}
              className={count === 0 && !on ? 'species-chip is-empty' : 'species-chip'}
              key={type}
              onClick={() => toggleType(type)}
              style={{ '--type': typeColor(type) } as React.CSSProperties}
              title={
                on
                  ? `Stop requiring ${type}`
                  : filters.types.length > 0
                    ? `${count} are also ${type}`
                    : `${count} ${type} types`
              }
              type="button"
            >
              {type}
              <small>{count}</small>
            </button>
          )
        })}
      </div>

      <div className="species-picker__stages">
        <div className="species-picker__segmented" role="group" aria-label="Evolution stage">
          {(Object.keys(STAGE_LABELS) as StageFilter[]).map((stage) => (
            <button
              aria-pressed={filters.stage === stage}
              key={stage}
              onClick={() => setFilters({ ...filters, stage })}
              type="button"
            >
              {STAGE_LABELS[stage]}
            </button>
          ))}
        </div>
        <span className="species-picker__count">
          {loading ? 'Loading…' : `${results.length} of ${rows.length}`}
          {filtered ? (
            <button onClick={() => setFilters(DEFAULT_FILTERS)} type="button">
              Clear filters
            </button>
          ) : null}
        </span>
      </div>

      <div className="species-picker__main">
        <div
          className="species-picker__list"
          onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
          ref={listRef}
          role="listbox"
        >
          {shown.map((row, index) => (
            <button
              aria-selected={row.entry.id === selectedId}
              className={index === activeIndex ? 'species-row is-active' : 'species-row'}
              key={row.entry.id}
              onClick={() => onChoose(row.entry)}
              onMouseEnter={() => setActiveIndex(index)}
              role="option"
              type="button"
            >
              <SpeciesImage label={row.name} source={graphics.species[row.entry.id]} />
              <span className="species-row__name">
                {row.name}
                <small>#{row.entry.id}</small>
              </span>
              <span className="species-row__types">
                {row.types.map((type) => (
                  <TypePill key={type} type={type} />
                ))}
              </span>
              <StatBars stats={row.entry.stats} />
              <span className="species-row__bst" title="Base stat total">
                {row.bst}
              </span>
            </button>
          ))}
          {results.length > shown.length ? (
            <p className="species-picker__more">
              {results.length - shown.length} more — add a type or a word to narrow the list.
            </p>
          ) : null}
          {!loading && results.length === 0 ? (
            <p className="species-picker__more">No Pokémon match all of that.</p>
          ) : null}
        </div>
        <SpeciesDetail
          row={active}
          source={active ? graphics.species[active.entry.id] : undefined}
        />
      </div>
    </div>
  )
}

function SpeciesImage({
  source,
  label,
  large = false
}: {
  readonly source: string | undefined
  readonly label: string
  readonly large?: boolean
}): React.JSX.Element {
  const className = large ? 'species-image species-image--large' : 'species-image'
  if (!source?.startsWith('data:image/')) return <i aria-hidden="true" className={className} />
  return <img alt={label} className={className} src={source} />
}

/** Six bars on one baseline: the shape of a species' stats at a glance. */
function StatBars({ stats }: { readonly stats: readonly (number | null)[] }): React.JSX.Element {
  return (
    <span
      aria-hidden="true"
      className="species-row__bars"
      title={stats.map((stat, index) => `${STAT_LABELS[index]} ${stat ?? '?'}`).join(' · ')}
    >
      {stats.map((stat, index) => (
        <i
          key={STAT_LABELS[index]}
          style={{ height: `${Math.min(100, ((stat ?? 0) / 160) * 100)}%` }}
        />
      ))}
    </span>
  )
}

const STAGE_DESCRIPTIONS = {
  unevolved: 'Unevolved — it evolves',
  middle: 'Middle stage',
  final: 'Fully evolved'
} as const

function SpeciesDetail({
  row,
  source
}: {
  readonly row: RosterRow | null
  readonly source: string | undefined
}): React.JSX.Element {
  if (!row) return <aside className="species-detail species-detail--empty" />
  const stage = stageOf(row.entry)
  return (
    <aside className="species-detail">
      <SpeciesImage label={row.name} large source={source} />
      <h3>
        {row.name} <small>#{row.entry.id}</small>
      </h3>
      {row.entry.constant ? <code>{row.entry.constant}</code> : null}
      <div className="species-detail__types">
        {row.types.map((type) => (
          <TypePill key={type} type={type} />
        ))}
      </div>
      <p className="species-detail__stage">
        {stage === 'final' && !row.entry.evolvesFrom
          ? 'Does not evolve'
          : STAGE_DESCRIPTIONS[stage]}
      </p>
      <dl className="species-detail__stats">
        {row.entry.stats.map((stat, index) => (
          <React.Fragment key={STAT_LABELS[index]}>
            <dt>{STAT_LABELS[index]}</dt>
            <dd>
              <i style={{ width: `${Math.min(100, ((stat ?? 0) / 200) * 100)}%` }} />
              <span>{stat ?? '—'}</span>
            </dd>
          </React.Fragment>
        ))}
        <dt>Total</dt>
        <dd className="species-detail__total">{row.bst}</dd>
      </dl>
      {row.abilities.length > 0 ? (
        <p className="species-detail__abilities">{row.abilities.join(' · ')}</p>
      ) : null}
    </aside>
  )
}
