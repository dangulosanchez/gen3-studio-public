import React from 'react'

/**
 * View state that survives switching tabs.
 *
 * A tab switch unmounts the editor being left, so every `useState` in it goes
 * back to its default: the NPC you had selected, the inspector panel you had
 * open, the list you had filtered. Coming back to where you were is most of
 * what tabs are for, and losing it is a tax paid dozens of times an hour.
 *
 * Keeping hidden tabs mounted would fix that wholesale, but it would also keep
 * their drafts alive after the shell has asked to discard them, and the Build
 * button reads "only the active editor holds a draft" as a fact. So instead
 * this is `useState` whose value outlives the component: kept in memory for
 * the life of the window, never written to disk, and never used for anything
 * that is a draft -- only for where you were standing.
 *
 * Put the document in the key when the value only means something for one
 * (`map.selectedEvent:${sessionId}:${map}`); leave it out for preferences like
 * which panel is open.
 */

const store = new Map<string, unknown>()

export function useSessionState<T>(
  key: string,
  initial: T
): [T, (next: React.SetStateAction<T>) => void] {
  // The first `initial` wins, as with `useState`; later ones are ignored.
  const [fallback] = React.useState(initial)
  const read = React.useCallback(
    (at: string): T => (store.has(at) ? (store.get(at) as T) : fallback),
    [fallback]
  )
  // Held with its key, so a key that changes while mounted -- another map in
  // the same component -- reads that key's value rather than showing the last.
  const [held, setHeld] = React.useState(() => ({ key, value: read(key) }))
  const value = held.key === key ? held.value : read(key)

  const set = React.useCallback(
    (next: React.SetStateAction<T>): void => {
      setHeld((current) => {
        const base = current.key === key ? current.value : read(key)
        const updated = typeof next === 'function' ? (next as (previous: T) => T)(base) : next
        store.set(key, updated)
        return { key, value: updated }
      })
    },
    [key, read]
  )
  return [value, set]
}

/** Seeds what a `useSessionState` will read on its next mount, e.g. a selection to arrive at. */
export function setSessionValue<T>(key: string, value: T): void {
  store.set(key, value)
}

/** A mutable value kept per key for the window's life; for things that are not rendered. */
export function sessionValue<T>(key: string, create: () => T): T {
  if (!store.has(key)) store.set(key, create())
  return store.get(key) as T
}
