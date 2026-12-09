import type { ProjectMapScriptsView, ProjectScriptPlace } from '@gen3/contracts'
import React, { useState } from 'react'
import { eventKey, eventWords } from './script-events'

/**
 * Where a script sits in the world, under its name: which events run it,
 * what else names it, and its name itself.
 *
 * - **Run by**: the people, triggers and signs on this map that run it, each
 *   a chip that can be let go, and a picker to give it to another. The change
 *   is held with the draft and staged with the file, so the label and the
 *   `map.json` that names it never disagree on disk.
 * - **Used by**: every other place in the project that names it — a `goto`
 *   in another script, another map's file, a shared script — each a link.
 * - **Rename**: the declaration and every reference in this file, and the
 *   events that run it. Refused, with the list, when another file names it:
 *   renaming from here would break that file's build.
 */

type ScriptEvent = NonNullable<ProjectMapScriptsView['events']>[number]

export function ScriptContext({
  name,
  mapName,
  events,
  uses,
  file,
  onAssign,
  onGoTo,
  onRename
}: {
  readonly name: string
  readonly mapName: string
  /** The map's events, with the scripts they will run once the draft is staged. */
  readonly events: readonly ScriptEvent[]
  /** Everywhere else that names it; null while being read. */
  readonly uses: readonly ProjectScriptPlace[] | null
  /** This map's script file, so its own references are not counted as elsewhere. */
  readonly file: string | null
  readonly onAssign: (event: ScriptEvent, script: string | null) => void
  readonly onGoTo: (place: ProjectScriptPlace) => void
  /** Returns why it refused, or null once done. */
  readonly onRename: (next: string) => string | null
}): React.JSX.Element {
  const [renaming, setRenaming] = useState<string | null>(null)
  const [refusal, setRefusal] = useState<string | null>(null)
  const [showUses, setShowUses] = useState(false)

  const runBy = events.filter((event) => event.script === name)
  const others = events.filter((event) => event.script !== name)
  // This file's own lines, and this map's own events, are what the editor and
  // Run by already show; anything else is somewhere else.
  const elsewhere = (uses ?? []).filter(
    (place) => place.file !== file && place.file !== `data/maps/${mapName}/map.json`
  )

  const submit = (): void => {
    if (renaming === null) return
    const next = renaming.trim()
    if (next === name) {
      setRenaming(null)
      return
    }
    if (!/^[A-Za-z_]\w*$/u.test(next)) {
      setRefusal('A label is letters, digits and underscores, and cannot start with a digit.')
      return
    }
    const why = onRename(next)
    if (why === null) {
      setRenaming(null)
      setRefusal(null)
    } else setRefusal(why)
  }

  return (
    <div className="script-context">
      <div className="script-context__row">
        <span className="script-context__label">Run by</span>
        {runBy.length === 0 ? (
          <span className="script-context__none">nothing on this map yet</span>
        ) : null}
        {runBy.map((event) => (
          <span className="script-context__chip" key={eventKey(event)}>
            {eventWords(event)}
            <button
              aria-label={`Stop ${eventWords(event)} running it`}
              onClick={() => onAssign(event, null)}
              title="Let this event go: it will run no script"
              type="button"
            >
              ✕
            </button>
          </span>
        ))}
        {others.length > 0 ? (
          <select
            aria-label="Give this script to an event"
            className="script-context__pick"
            onChange={(event) => {
              const chosen = others.find((entry) => eventKey(entry) === event.target.value)
              if (chosen !== undefined) onAssign(chosen, name)
              event.target.value = ''
            }}
            value=""
          >
            <option value="">+ Run by…</option>
            {others.map((event) => (
              <option key={eventKey(event)} value={eventKey(event)}>
                {eventWords(event)}
                {event.script === null ? '' : ` — now runs ${event.script}`}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      <div className="script-context__row">
        <span className="script-context__label">Used by</span>
        {uses === null ? (
          <span className="script-context__none">looking…</span>
        ) : elsewhere.length === 0 ? (
          <span className="script-context__none">nothing else names it</span>
        ) : (
          <button
            aria-expanded={showUses}
            className="script-context__count"
            onClick={() => setShowUses(!showUses)}
            type="button"
          >
            {elsewhere.length} {elsewhere.length === 1 ? 'place' : 'places'} {showUses ? '▾' : '▸'}
          </button>
        )}
        <span className="script-context__spacer" />
        {renaming === null ? (
          <button
            className="script-context__rename"
            onClick={() => setRenaming(name)}
            title="Rename it here, in this file and in the events that run it"
            type="button"
          >
            Rename
          </button>
        ) : (
          <form
            className="script-context__renaming"
            onSubmit={(event) => {
              event.preventDefault()
              submit()
            }}
          >
            <input
              aria-label="New name"
              autoFocus
              onChange={(event) => setRenaming(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') setRenaming(null)
              }}
              spellCheck={false}
              value={renaming}
            />
            <button className="script-actions__button is-primary" type="submit">
              Rename
            </button>
            <button
              className="script-actions__button"
              onClick={() => {
                setRenaming(null)
                setRefusal(null)
              }}
              type="button"
            >
              Cancel
            </button>
          </form>
        )}
      </div>
      {refusal !== null ? <p className="script-context__refusal">{refusal}</p> : null}
      {showUses && elsewhere.length > 0 ? (
        <ul className="script-context__uses">
          {elsewhere.map((place, index) => (
            <li key={index}>
              <button onClick={() => onGoTo(place)} type="button">
                <span className="script-context__where">
                  {place.map ?? place.file}
                  {place.line > 0 ? `:${place.line}` : ''}
                </span>
                <code>{place.text}</code>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
