import React from 'react'
import { findDestination } from './destinations'

/**
 * The working set, and a way back.
 *
 * Thirty destinations and one visible at a time meant every cross-reference —
 * a spare flag, the script that will set it, the map its trigger sits on — lost
 * the place you came from. Tabs make what you are working across visible and
 * one keystroke apart.
 *
 * **They switch; they do not preserve.** Only the active tab is mounted, so
 * returning to one re-reads the ROM rather than restoring a scroll position.
 * Keeping every open panel mounted would preserve state, and would also keep a
 * rendered map and a 16,000-string index alive per tab; the honest version is a
 * fast switcher, and a detached window is what to use when two things really do
 * need to be open at once.
 */
export function EditorTabs({
  tabs,
  activeId,
  onSelect,
  onClose,
  onDetach
}: {
  readonly tabs: readonly string[]
  readonly activeId: string
  readonly onSelect: (id: string) => void
  readonly onClose: (id: string) => void
  readonly onDetach: (id: string) => void
}): React.JSX.Element | null {
  if (tabs.length === 0) return null

  return (
    <div className="tabs" role="tablist">
      {tabs.map((id) => {
        const label = findDestination(id)?.label ?? id
        const active = id === activeId
        return (
          <div className={active ? 'tab tab--active' : 'tab'} key={id}>
            <button
              aria-selected={active}
              className="tab__label"
              onClick={() => onSelect(id)}
              role="tab"
              type="button"
            >
              {label}
            </button>
            <button
              aria-label={`Open ${label} in a new window`}
              className="tab__action"
              onClick={() => onDetach(id)}
              title="Open in a new window"
              type="button"
            >
              ⧉
            </button>
            {tabs.length > 1 && (
              <button
                aria-label={`Close ${label}`}
                className="tab__action"
                onClick={() => onClose(id)}
                title="Close"
                type="button"
              >
                ×
              </button>
            )}
          </div>
        )
      })}
    </div>
  )
}
