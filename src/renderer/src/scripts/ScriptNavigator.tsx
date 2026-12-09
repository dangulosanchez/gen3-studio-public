import type {
  ProjectMapScriptsView,
  ProjectScriptMapSummary,
  ProjectScriptSearchView
} from '@gen3/contracts'
import React, { useEffect, useRef, useState } from 'react'
import { revealElement } from '../shell/reveal'
import { shortName, type PoryTreeItem, type PoryTreeKind } from './pory-tree'

/**
 * The project's maps as a tree, each open map as what its file declares.
 *
 * It replaces a table that could only choose a map: the map was then one
 * long page of every script it had, and finding the one you came to edit
 * meant scrolling past the rest. Here a map opens into its scripts — named
 * short, with the event that runs each — its texts and its movements, and
 * choosing one is what the editor beside it shows. The map itself stays a
 * choice too: *Whole file* is every declaration at once, as before.
 *
 * Only the chosen map is read, so only it opens; the rest are names until
 * chosen. Up and Down move between rows, as in any tree.
 */

const GROUPS: readonly { readonly title: string; readonly kinds: readonly PoryTreeKind[] }[] = [
  { title: 'Scripts', kinds: ['mapscripts', 'script', 'raw'] },
  { title: 'Texts', kinds: ['text'] },
  { title: 'Movements', kinds: ['movement'] },
  { title: 'Marts', kinds: ['mart'] }
]

const GLYPHS: Readonly<Record<PoryTreeKind, string>> = {
  mapscripts: '⚑',
  // Not a caret: a script does not open into anything here.
  script: '•',
  raw: '◦',
  text: '❝',
  movement: '↝',
  mart: '¤'
}

function sourceBadge(map: ProjectScriptMapSummary): string {
  if (map.source === 'pory') return map.stub ? 'empty' : ''
  if (map.source === 'asm') return map.stub ? 'stub' : 'asm'
  return 'none'
}

export function ScriptNavigator({
  maps,
  selectedName,
  view,
  items,
  focus,
  dirty,
  open,
  onSelectMap,
  onToggleOpen,
  onFocus,
  onNewScript,
  toolbar,
  found = null,
  onOpenFound,
  mapsMatch = false
}: {
  readonly maps: readonly ProjectScriptMapSummary[]
  readonly selectedName: string | null
  /** The chosen map's scripts, once read. */
  readonly view: ProjectMapScriptsView | null
  /** What the chosen map's draft declares, read from the draft as it is typed. */
  readonly items: readonly PoryTreeItem[]
  /** The declaration being edited; null for the whole file. */
  readonly focus: string | null
  /** The chosen map's draft differs from its file. */
  readonly dirty: boolean
  readonly open: boolean
  readonly onSelectMap: (name: string) => void
  readonly onToggleOpen: () => void
  readonly onFocus: (name: string | null) => void
  /** Null when the chosen map cannot take a new script (not poryscript yet). */
  readonly onNewScript: (() => void) | null
  /** The search and filter, above the tree. */
  readonly toolbar: React.ReactNode
  /** Lines of the project's scripts matching the search, when there is one. */
  readonly found?: ProjectScriptSearchView | null
  readonly onOpenFound?: (place: ProjectScriptSearchView['places'][number]) => void
  /**
   * The search also names maps. Then it was most likely a map being looked
   * for, and the lines in scripts wait behind one line rather than pushing
   * the maps down the panel.
   */
  readonly mapsMatch?: boolean
}): React.JSX.Element {
  const [openedFor, setOpenedFor] = useState<string | null>(null)
  const treeRef = useRef<HTMLUListElement | null>(null)
  useEffect(() => {
    revealElement(treeRef.current?.querySelector('.script-tree__map.is-selected'))
  }, [selectedName])

  // Who runs each script: the events whose script it is, from the map's own
  // `map.json`, so `LittleBoy` says it is object 0's.
  const runBy = new Map<string, string[]>()
  for (const reference of view?.references ?? []) {
    const who = reference.localId
      ? reference.localId.replace(/^LOCALID_/u, '').toLowerCase()
      : `${reference.kind} ${reference.index}`
    runBy.set(reference.script, [...(runBy.get(reference.script) ?? []), who])
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLUListElement>): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    const rows = [
      ...(treeRef.current?.querySelectorAll<HTMLButtonElement>('.script-tree__row') ?? [])
    ]
    const at = rows.indexOf(document.activeElement as HTMLButtonElement)
    if (at === -1) return
    event.preventDefault()
    rows[Math.max(0, Math.min(rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus()
  }

  const loaded = view !== null && view.status === 'ready' && view.map === selectedName

  return (
    <nav aria-label="Maps and their scripts" className="script-tree">
      <div className="script-tree__toolbar">{toolbar}</div>
      <ul className="script-tree__maps" onKeyDown={onKeyDown} ref={treeRef} role="tree">
        {found !== null && found.places.length > 0 ? (
          <li className="script-tree__group script-tree__found" role="none">
            {mapsMatch && openedFor !== found.query ? (
              <button
                className="script-tree__row script-tree__found-toggle"
                onClick={() => setOpenedFor(found.query)}
                type="button"
              >
                {found.places.length}
                {found.truncated ? '+' : ''} lines in scripts mention “{found.query}” ▸
              </button>
            ) : (
              <>
                <span className="script-tree__group-title">
                  In scripts · {found.places.length}
                  {found.truncated ? '+' : ''}
                </span>
                <ul role="group">
                  {found.places.map((place, index) => (
                    <li key={index} role="treeitem" aria-selected={false}>
                      <button
                        className="script-tree__row script-tree__hit"
                        onClick={() => onOpenFound?.(place)}
                        title={`${place.file}:${place.line}`}
                        type="button"
                      >
                        <span className="script-tree__hit-where">
                          {place.map ?? place.file.replace(/^data\//u, '')}
                          {place.script !== null
                            ? ` › ${place.map !== null ? shortName(place.script, place.map) : place.script}`
                            : ''}
                        </span>
                        <span className="script-tree__hit-text">{place.text}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </li>
        ) : null}
        {maps.map((map) => {
          const selected = map.name === selectedName
          const expanded = selected && open && loaded
          const badge = sourceBadge(map)
          return (
            <li
              aria-expanded={selected ? expanded : false}
              aria-selected={selected && focus === null}
              key={map.name}
              role="treeitem"
            >
              <button
                className={`script-tree__row script-tree__map${selected ? ' is-selected' : ''}${
                  selected && focus === null ? ' is-current' : ''
                }`}
                onClick={() => (selected ? onToggleOpen() : onSelectMap(map.name))}
                title={
                  map.undeclared > 0
                    ? `${map.undeclared} event${map.undeclared === 1 ? '' : 's'} name a script nothing declares`
                    : undefined
                }
                type="button"
              >
                <span aria-hidden className="script-tree__caret">
                  {expanded ? '▾' : '▸'}
                </span>
                <span className="script-tree__name">{map.name}</span>
                {selected && dirty ? (
                  <span className="script-tree__dirty" title="Changed, not staged">
                    ●
                  </span>
                ) : null}
                {map.undeclared > 0 ? (
                  <span className="script-tree__badge is-problem">{map.undeclared} missing</span>
                ) : null}
                {badge !== '' ? <span className="script-tree__badge">{badge}</span> : null}
              </button>
              {expanded ? (
                <ul className="script-tree__items" role="group">
                  <li role="treeitem" aria-selected={focus === null}>
                    <button
                      className={`script-tree__row script-tree__item is-file${focus === null ? ' is-current' : ''}`}
                      onClick={() => onFocus(null)}
                      type="button"
                    >
                      <span aria-hidden className="script-tree__glyph">
                        ≡
                      </span>
                      <span className="script-tree__name">Whole file</span>
                    </button>
                  </li>
                  {GROUPS.map((group) => {
                    const members = items.filter((item) => group.kinds.includes(item.kind))
                    if (members.length === 0 && !(group.title === 'Scripts' && onNewScript))
                      return null
                    return (
                      <li className="script-tree__group" key={group.title} role="none">
                        <span className="script-tree__group-title">{group.title}</span>
                        <ul role="group">
                          {members.map((item) => {
                            const who = runBy.get(item.name)
                            return (
                              <li
                                aria-selected={focus === item.name}
                                key={`${item.kind}:${item.name}`}
                                role="treeitem"
                              >
                                <button
                                  className={`script-tree__row script-tree__item is-${item.kind}${
                                    focus === item.name ? ' is-current' : ''
                                  }`}
                                  onClick={() => onFocus(item.name)}
                                  title={item.name}
                                  type="button"
                                >
                                  <span aria-hidden className="script-tree__glyph">
                                    {GLYPHS[item.kind]}
                                  </span>
                                  <span className="script-tree__name">{item.short}</span>
                                  {item.kind === 'raw' ? (
                                    <span className="script-tree__badge">asm</span>
                                  ) : null}
                                  {who !== undefined ? (
                                    <span className="script-tree__who">{who.join(', ')}</span>
                                  ) : null}
                                </button>
                              </li>
                            )
                          })}
                          {group.title === 'Scripts' && onNewScript !== null ? (
                            <li role="none">
                              <button
                                className="script-tree__row script-tree__new"
                                onClick={onNewScript}
                                type="button"
                              >
                                + New script
                              </button>
                            </li>
                          ) : null}
                        </ul>
                      </li>
                    )
                  })}
                </ul>
              ) : null}
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
