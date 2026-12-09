import { parsePory, type PorySpan } from '@gen3/rom-scripts'
import React, { useState } from 'react'
import { familyListId } from './pory-lists'
import {
  addEntry,
  addRow,
  entryText,
  MAP_SCRIPT_WORDS,
  readMapScripts,
  removeEntry,
  replaceSpan,
  type MapScriptTarget
} from './pory-mapscripts'
import { appendScript } from './pory-tree'

/**
 * A map's own scripts table, in words: what runs when the map loads, when
 * the player comes in, on each frame while a story variable says so. Each
 * entry names a script — a link to it — or holds steps written in place,
 * which are edited in Source. Adding an entry makes the script it runs too,
 * one that compiles, so the table never points at nothing.
 */

const SCRIPT_LIST = 'pory-outline-script-labels'

function words(type: string): string {
  return MAP_SCRIPT_WORDS[type] ?? type
}

/** `MAP_SCRIPT_ON_FRAME_TABLE` → `OnFrame`, for naming the script an entry makes. */
function stem(type: string): string {
  return type
    .replace(/^MAP_SCRIPT_/u, '')
    .replace(/_TABLE$/u, '')
    .toLowerCase()
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('')
}

export function MapScriptsEditor({
  source,
  span,
  types,
  onChange,
  onGoTo,
  onShowSource
}: {
  readonly source: string
  /** The `mapscripts` statement's span in the file. */
  readonly span: PorySpan
  /** The project's `MAP_SCRIPT_` names; the known ones when it has not been read. */
  readonly types: readonly string[]
  readonly onChange: (next: string) => void
  readonly onGoTo: ((label: string) => void) | null
  readonly onShowSource: (offset: number) => void
}): React.JSX.Element {
  const block = readMapScripts(source, span)
  const [adding, setAdding] = useState('')
  if (block === null)
    return <p className="crud-command-note">This table could not be read; edit it in Source.</p>

  const prefix = block.name.replace(/_MapScripts$/u, '')
  const offered = (types.length > 0 ? types : Object.keys(MAP_SCRIPT_WORDS)).filter(
    (type) => type !== 'MAP_SCRIPT_TERMINATOR'
  )
  // A name typed away to nothing would leave the table unreadable mid-word.
  const write = (target: PorySpan, text: string): void => {
    if (text.trim() !== '') onChange(replaceSpan(source, target, text.trim()))
  }

  const add = (type: string): void => {
    const taken = new Set(
      parsePory(source).statements.flatMap((statement) =>
        'name' in statement ? [statement.name] : []
      )
    )
    let label = `${prefix}_${stem(type)}`
    for (let count = 2; taken.has(label); count += 1) label = `${prefix}_${stem(type)}${count}`
    const withEntry = addEntry(source, block, entryText(type, label))
    // A map script runs with nobody to face: its script starts as just `end`.
    onChange(appendScript(withEntry, label, ['end']))
    setAdding('')
  }

  const target = (value: MapScriptTarget): React.JSX.Element =>
    value.kind === 'label' ? (
      <>
        <input
          aria-label="Which script"
          list={SCRIPT_LIST}
          onChange={(event) => write(value.span, event.target.value)}
          spellCheck={false}
          value={value.name}
        />
        {onGoTo !== null ? (
          <button
            className="pory-step__goto is-detail"
            onClick={() => onGoTo(value.name)}
            title={`Open ${value.name}`}
            type="button"
          >
            ↗
          </button>
        ) : null}
      </>
    ) : (
      <>
        <span className="map-scripts__inline">steps written here</span>
        <button
          className="button button--quiet"
          onClick={() => onShowSource(value.span.start)}
          type="button"
        >
          Edit in Source
        </button>
      </>
    )

  return (
    <section className="pory-outline__script map-scripts">
      <header className="pory-outline__script-head">
        <span className="pory-outline__script-role">What runs on its own</span>
        <button
          className="button button--quiet pory-outline__source"
          onClick={() => onShowSource(span.start)}
          title="Show this table in Source"
          type="button"
        >
          Source
        </button>
      </header>
      {block.entries.length === 0 ? (
        <p className="crud-command-note">Nothing runs on its own on this map yet.</p>
      ) : null}
      <ul className="map-scripts__entries">
        {block.entries.map((entry, index) => (
          <li className="map-scripts__entry" key={`${entry.type}:${index}`}>
            <div className="map-scripts__line">
              <span className="map-scripts__when" title={entry.type}>
                {words(entry.type)}
              </span>
              {entry.target !== null ? target(entry.target) : null}
              <button
                aria-label="Remove this entry"
                className="pory-condition__remove"
                onClick={() => onChange(removeEntry(source, entry))}
                type="button"
              >
                ✕
              </button>
            </div>
            {entry.rows !== null ? (
              <ol className="map-scripts__rows">
                {entry.rows.map((row, rowIndex) => (
                  <li className="map-scripts__line" key={rowIndex}>
                    <input
                      aria-label="Variable"
                      className="map-scripts__variable"
                      list={familyListId('VAR_')}
                      onChange={(event) => write(row.variableSpan, event.target.value)}
                      spellCheck={false}
                      value={row.variable}
                    />
                    <span className="map-scripts__is">is</span>
                    <input
                      aria-label="Value"
                      className="map-scripts__value"
                      onChange={(event) => write(row.valueSpan, event.target.value)}
                      spellCheck={false}
                      value={row.value}
                    />
                    <span className="map-scripts__is">→</span>
                    {target(row.target)}
                    <button
                      aria-label="Remove this row"
                      className="pory-condition__remove"
                      onClick={() => onChange(removeEntry(source, row))}
                      type="button"
                    >
                      ✕
                    </button>
                  </li>
                ))}
                <li>
                  <button
                    className="pory-condition__add"
                    onClick={() => {
                      const first = entry.rows?.[0]
                      const label =
                        first?.target.kind === 'label'
                          ? first.target.name
                          : `${prefix}_${stem(entry.type)}`
                      onChange(
                        addRow(source, entry, `${first?.variable ?? 'VAR_TEMP_0'}, 0: ${label}`)
                      )
                    }}
                    type="button"
                  >
                    + Add a row
                  </button>
                </li>
              </ol>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="map-scripts__add">
        <select
          aria-label="Add something that runs on its own"
          onChange={(event) => setAdding(event.target.value)}
          value={adding}
        >
          <option value="">+ Add: when should a script run?</option>
          {offered.map((type) => (
            <option key={type} value={type}>
              {words(type)}
            </option>
          ))}
        </select>
        <button
          className="script-actions__button"
          disabled={adding === ''}
          onClick={() => add(adding)}
          type="button"
        >
          Add
        </button>
      </div>
    </section>
  )
}
