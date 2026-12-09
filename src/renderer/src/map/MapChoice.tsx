import React, { useId, useMemo, useState } from 'react'
import type { MapSummary } from '@gen3/contracts'
import { mapKey, mapLabel, type MapRef } from './map-identity'
import { matchingMaps, matchSummary, VISIBLE_MAP_RESULTS, type NamedGroup } from './map-choices'

/**
 * Choosing a map, in the one place that knows how.
 *
 * Every surface that names a map — a warp's destination, a connection's other
 * side, the map a new one is based on — used to do it differently: a native
 * `<select>` holding the first 200 of 518, a filter over the first 40, an
 * eight-result list with no keyboard. Same question, four answers, three of
 * them wrong about how many maps exist.
 *
 * The rules here: the search reads the whole catalogue, the visible list is
 * capped and *says so*, arrow keys and Enter work, and a value the ROM holds
 * but the catalogue cannot explain is shown as itself rather than erased.
 */
export function MapChoice({
  maps,
  groups = [],
  value,
  label,
  placeholder = 'Name, group number, or 3.1',
  detail,
  disabled = false,
  onPick
}: {
  readonly maps: readonly MapSummary[]
  /** Group names, when the caller has them: they become searchable too. */
  readonly groups?: readonly NamedGroup[]
  /** What is chosen now — possibly a map this ROM does not have. */
  readonly value: MapRef | null
  readonly label: string
  readonly placeholder?: string
  /** An extra line per result, for pickers where size or layout decides. */
  readonly detail?: (map: MapSummary) => string
  readonly disabled?: boolean
  readonly onPick: (map: MapSummary) => void
}): React.JSX.Element {
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(false)
  const [highlighted, setHighlighted] = useState(0)
  const listId = `map-choice-${useId().replaceAll(':', '')}`

  const chosen = value
    ? (maps.find((map) => map.group === value.group && map.number === value.number) ?? null)
    : null

  const all = useMemo(() => matchingMaps(maps, query, groups), [maps, query, groups])
  const shown = all.slice(0, VISIBLE_MAP_RESULTS)
  const note = matchSummary(all.length, shown.length, query)

  // Clamped as it is read rather than corrected afterwards: a search that
  // narrows must not leave the highlight pointing past the end of the list, and
  // deriving it means there is no moment where it does.
  const active = highlighted < shown.length ? highlighted : 0

  const choose = (map: MapSummary): void => {
    onPick(map)
    setQuery('')
    setOpen(false)
    setHighlighted(0)
  }

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      setOpen(false)
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      setOpen(true)
      setHighlighted((current) => {
        if (shown.length === 0) return 0
        const from = current < shown.length ? current : 0
        const step = event.key === 'ArrowDown' ? 1 : shown.length - 1
        return (from + step) % shown.length
      })
      return
    }
    if (event.key === 'Enter') {
      const pick = shown[active]
      if (open && pick) {
        event.preventDefault()
        choose(pick.map)
      }
    }
  }

  return (
    <div
      className="map-choice"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false)
      }}
    >
      <label className="event-field">
        <span className="field-label">{label}</span>
        <input
          aria-autocomplete="list"
          aria-controls={listId}
          aria-expanded={open}
          className="map-choice-input"
          disabled={disabled}
          onChange={(event) => {
            setQuery(event.target.value)
            setOpen(true)
            setHighlighted(0)
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={onKeyDown}
          placeholder={placeholder}
          role="combobox"
          type="text"
          value={open ? query : chosenText(chosen, value)}
        />
      </label>

      {open ? (
        <div className="map-choice-results" id={listId} role="listbox">
          {shown.map((match, index) => (
            <button
              aria-selected={index === active}
              className={
                index === active
                  ? 'map-choice-result map-choice-result--highlighted'
                  : 'map-choice-result'
              }
              key={mapKey(match.map)}
              // The mouse must not close the list before the click lands.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => choose(match.map)}
              onMouseEnter={() => setHighlighted(index)}
              role="option"
              type="button"
            >
              <span className="map-choice-name">{mapLabel(match.map)}</span>
              <span className="overview-datum">
                {mapKey(match.map)}
                {match.groupLabel ? ` · ${match.groupLabel}` : ''}
                {detail ? ` · ${detail(match.map)}` : ''}
              </span>
            </button>
          ))}
          {note ? <p className="map-choice-note">{note}</p> : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * What the closed field reads.
 *
 * A destination the ROM holds but this ROM has no map for is stated plainly —
 * the alternative is a blank field, which reads as "nothing is set" when
 * something very much is.
 */
function chosenText(chosen: MapSummary | null, value: MapRef | null): string {
  if (chosen) return `${mapLabel(chosen)} · ${mapKey(chosen)}`
  if (value) return `Map ${value.group}.${value.number} — not in this ROM`
  return ''
}
