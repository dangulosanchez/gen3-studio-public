import type { FoundThing, RomTextSummary } from '@gen3/contracts'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { requireStudioApi } from '../studio-api'
import {
  allDestinations,
  rankDestinations,
  type Destination,
  type DestinationBackend
} from './destinations'

/**
 * One box that goes anywhere, and finds anything.
 *
 * Thirty destinations is past the point where a tree is a way of *finding*
 * something — it is only a way of listing it. A palette scales where another
 * round of regrouping does not, and it retires the activity bar's Search button
 * by finally answering the question that button never had an answer to: what
 * does search search?
 *
 * The answer here is all three. Typing matches destinations by subsequence, so
 * "flyd" reaches Fly Destinations. It also matches the document's own *things*
 * — maps, species, items, moves, trainers, abilities, types — because ranking
 * thirty workspace names in a document holding 976 maps and 861 trainers meant
 * "Route 18" found nothing at all. Prefixing with `>` searches the game's words
 * instead, and picking one opens Text Search on it.
 *
 * Places come first and arrive instantly; things follow a beat later, because
 * they are a read and the box must never wait on one. Nothing reorders under
 * the cursor once it has landed — a list that shuffles as you read it is a list
 * that picks the wrong row.
 */

/** Typing this first searches the ROM's words rather than the app's places. */
const TEXT_PREFIX = '>'

export function CommandPalette({
  open,
  sessionId,
  backend,
  onClose,
  onNavigate,
  onOpenThing
}: {
  readonly open: boolean
  readonly sessionId: string | null
  /** Which kind of document is open, so the palette offers what can be read. */
  readonly backend: DestinationBackend | null
  readonly onClose: () => void
  /**
   * `text` is set when the pick was a string rather than a destination, and
   * `searched` is what was typed to find it — which is what the panel needs to
   * repeat the search, since the matched line itself would find nothing.
   */
  readonly onNavigate: (destinationId: string, text?: RomTextSummary, searched?: string) => void
  /** A map, a trainer, an item — opened where it lives. */
  readonly onOpenThing: (thing: FoundThing) => void
}): React.JSX.Element | null {
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const [matches, setMatches] = useState<readonly RomTextSummary[]>([])
  const [things, setThings] = useState<readonly FoundThing[]>([])
  const [searching, setSearching] = useState(false)
  const inputRef = useRef<HTMLInputElement | null>(null)

  const searchingText = query.startsWith(TEXT_PREFIX)
  const textQuery = searchingText ? query.slice(TEXT_PREFIX.length).trim() : ''

  const destinations = useMemo(
    () => (searchingText ? [] : rankDestinations(query, allDestinations(backend)).slice(0, 40)),
    [query, searchingText, backend]
  )

  // Reopening should not resume somebody else's half-typed search. The parent
  // remounts this on every open (see its `key`), so the reset is the initial
  // state rather than an effect that would set state during a render pass.
  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open])

  // The results state is only ever *filled* here; emptying it is a derivation
  // (`visibleMatches`), because clearing it in the effect body would set state
  // during the same pass that read it.
  useEffect(() => {
    if (!open || !searchingText || !sessionId || textQuery.length < 2) return () => undefined
    let canceled = false
    const timer = setTimeout(() => {
      setSearching(true)
      void requireStudioApi()
        .searchRomText({ sessionId, query: textQuery, limit: 40 })
        .then((result) => {
          if (!canceled) setMatches(result.matches)
        })
        .catch(() => undefined)
        .finally(() => {
          if (!canceled) setSearching(false)
        })
    }, 180)
    return () => {
      canceled = true
      clearTimeout(timer)
    }
  }, [open, searchingText, sessionId, textQuery])

  // Things arrive a beat after places, so they go *after* them: a row landing
  // above the cursor would move what is under it just as somebody presses
  // Enter. Capped so the box stays a box.
  const visibleThings = useMemo(
    () => (searchingText ? [] : things.slice(0, 12)),
    [searchingText, things]
  )
  // Same debounce and same cancellation as the text search below it: the box
  // is typed into fast, and a stale answer arriving late would replace a fresh
  // one. Emptied by derivation rather than in the effect, for the reason above.
  useEffect(() => {
    if (!open || searchingText || !sessionId || query.trim().length < 2) return () => undefined
    let canceled = false
    const timer = setTimeout(() => {
      void requireStudioApi()
        .searchEverything({ sessionId, query: query.trim(), limit: 24 })
        .then((result) => {
          if (!canceled) setThings(result.things)
        })
        .catch(() => undefined)
    }, 140)
    return () => {
      canceled = true
      clearTimeout(timer)
    }
  }, [open, searchingText, sessionId, query])

  const visibleMatches = useMemo(
    () => (searchingText && textQuery.length >= 2 ? matches : []),
    [matches, searchingText, textQuery]
  )
  const rowCount = searchingText
    ? visibleMatches.length
    : destinations.length + visibleThings.length

  const choose = useCallback(
    (index: number): void => {
      if (searchingText) {
        const hit = visibleMatches[index]
        if (hit) onNavigate('text-search', hit, textQuery)
      } else if (index < destinations.length) {
        const hit = destinations[index]
        if (hit) onNavigate(hit.id)
      } else {
        const thing = visibleThings[index - destinations.length]
        if (thing) onOpenThing(thing)
      }
      onClose()
    },
    [
      destinations,
      visibleThings,
      visibleMatches,
      onClose,
      onNavigate,
      onOpenThing,
      searchingText,
      textQuery
    ]
  )

  if (!open) return null

  const onKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose()
    } else if (event.key === 'ArrowDown') {
      event.preventDefault()
      setCursor((current) => (rowCount === 0 ? 0 : (current + 1) % rowCount))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setCursor((current) => (rowCount === 0 ? 0 : (current - 1 + rowCount) % rowCount))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(cursor)
    }
  }

  return (
    <div className="palette-scrim" onMouseDown={onClose} role="presentation">
      <div
        className="palette"
        onMouseDown={(event) => event.stopPropagation()}
        role="dialog"
        aria-label="Command palette"
      >
        <input
          aria-label="Go to, or search the ROM’s text with >"
          className="palette__input"
          onChange={(event) => {
            setQuery(event.target.value)
            setCursor(0)
          }}
          onKeyDown={onKeyDown}
          placeholder="Go to…  or > to search the game’s words"
          ref={inputRef}
          type="text"
          value={query}
        />

        <ol className="palette__results">
          {searchingText ? (
            textQuery.length < 2 ? (
              <li className="palette__hint">Type at least two letters to search the ROM.</li>
            ) : visibleMatches.length === 0 ? (
              <li className="palette__hint">{searching ? 'Searching…' : 'Nothing matches.'}</li>
            ) : (
              visibleMatches.map((hit, index) => (
                <li key={hit.offset}>
                  <button
                    className={
                      index === cursor ? 'palette__row palette__row--active' : 'palette__row'
                    }
                    onClick={() => choose(index)}
                    onMouseEnter={() => setCursor(index)}
                    type="button"
                  >
                    <span className="palette__text">{hit.text}</span>
                    <span className="palette__meta">0x{hit.offset.toString(16).toUpperCase()}</span>
                  </button>
                </li>
              ))
            )
          ) : rowCount === 0 ? (
            <li className="palette__hint">Nothing matches.</li>
          ) : (
            <>
              {destinations.map((entry: Destination, index) => (
                <li key={entry.id}>
                  <button
                    className={
                      index === cursor ? 'palette__row palette__row--active' : 'palette__row'
                    }
                    onClick={() => choose(index)}
                    onMouseEnter={() => setCursor(index)}
                    type="button"
                  >
                    <span className="palette__label">{entry.label}</span>
                    <span className="palette__meta">{entry.group}</span>
                  </button>
                </li>
              ))}
              {visibleThings.map((thing, at) => {
                const index = destinations.length + at
                return (
                  <li key={`${thing.kind}:${thing.label}:${thing.mapKey}:${thing.search}`}>
                    <button
                      className={
                        index === cursor ? 'palette__row palette__row--active' : 'palette__row'
                      }
                      onClick={() => choose(index)}
                      onMouseEnter={() => setCursor(index)}
                      type="button"
                    >
                      <span className="palette__kind">{thing.kind}</span>
                      <span className="palette__label">{thing.label}</span>
                      <span className="palette__meta">{thing.detail}</span>
                    </button>
                  </li>
                )
              })}
            </>
          )}
        </ol>
      </div>
    </div>
  )
}
