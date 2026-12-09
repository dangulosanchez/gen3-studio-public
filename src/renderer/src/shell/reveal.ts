import React from 'react'

/**
 * Keeps the selected row of a list in sight.
 *
 * Whenever a row becomes the selected one -- on mount, on coming back from
 * another tab, after something elsewhere picked it -- it is scrolled into the
 * middle of its list if any of it is out of sight, and left exactly where it
 * is if not, so clicking a row you can already see never moves the list under
 * your cursor.
 *
 * Centred rather than `scrollIntoView({ block: 'nearest' })`, which parks the
 * row on the list's edge, where a sticky group heading covers it. And only the
 * row's own scrolling list moves: `scrollIntoView` would also scroll every
 * ancestor that can, including panels with `overflow: hidden`.
 */
export function revealElement(element: Element | null | undefined): void {
  if (!element) return
  let list = element.parentElement
  while (
    list &&
    !(list.scrollHeight > list.clientHeight && /auto|scroll/u.test(getComputedStyle(list).overflowY))
  ) {
    list = list.parentElement
  }
  if (!list) return
  const box = element.getBoundingClientRect()
  const view = list.getBoundingClientRect()
  if (box.top >= view.top && box.bottom <= view.bottom) return
  list.scrollTop += box.top - view.top - (view.height - box.height) / 2
}

/** `revealElement` for one row: attach the ref, pass whether it is selected. */
export function useRevealWhenSelected<T extends HTMLElement>(
  selected: boolean
): React.RefObject<T | null> {
  const ref = React.useRef<T | null>(null)
  React.useEffect(() => {
    if (selected) revealElement(ref.current)
  }, [selected])
  return ref
}
